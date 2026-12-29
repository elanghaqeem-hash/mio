/**
 * Drawing a raster layer, and refusing to draw a lie.
 *
 * Importing an image gave a layer an asset, but the canvas had no branch for `type: 'raster'`, so
 * the picture never appeared. Two properties matter beyond it appearing:
 *
 * 1. A lost source must not render as an empty area. A transparent image and vanished pixels look
 *    identical on a canvas, and the operator has to be able to tell them apart.
 * 2. The image source is built from a document, which is a file a person can edit. Its media type
 *    is checked against the import allowlist rather than trusted, because this string is handed to
 *    an image loader.
 */
import fs from 'node:fs';
import path from 'node:path';
import { planRasterLayerSources, dataUrlForPayload } from '../../src/creative/RasterLayerRender';
import { registerProjectBackedAsset, type ProjectAssetRecord, type ProjectAssetStore } from '../../src/creative/ProjectAssetBridge';
import { CreativeDocumentKernel } from '../../src/creative/CreativeDocumentKernel';
import { createCreativeDocument } from '../../src/creative/CreativeDocumentFactory';
import type { CreativeDocument } from '../../src/types/creativeDocument';

let failures = 0;
const check = (ok: boolean, name: string): void => {
  if (ok) { console.log(`\u2713 [PASS] ${name}`); return; }
  console.error(`\u2717 [FAIL] ${name}`);
  failures += 1;
};
const readSource = (relativePath: string): string =>
  fs.readFileSync(path.resolve(relativePath), 'utf8').replace(/\r\n/g, '\n');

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

const PIXELS = 'iVBORw0KGgoAAAANSUhEUg==';
const rasterLayer = (id: string, assetId?: string) => ({ id, type: 'raster', ...(assetId ? { assetId } : {}) });

function main(): void {
  // The source string, built only from an allowed format.
  check(dataUrlForPayload({ mediaType: 'image/png', bytesBase64: PIXELS }) === `data:image/png;base64,${PIXELS}`,
    'a PNG payload becomes a data URL of exactly its media type and bytes');
  for (const mediaType of ['image/jpeg', 'image/gif', 'image/webp']) {
    check(dataUrlForPayload({ mediaType, bytesBase64: PIXELS })?.startsWith(`data:${mediaType};base64,`) === true,
      `${mediaType} is an allowed layer source`);
  }
  // The hardening: a document is editable, and this string is handed to an image loader.
  for (const mediaType of ['image/svg+xml', 'text/html', 'application/javascript', 'text/plain', '']) {
    check(dataUrlForPayload({ mediaType, bytesBase64: PIXELS }) === null,
      `${mediaType || '(empty)'} is refused as a layer source`);
  }
  check(dataUrlForPayload({ mediaType: 'image/png', bytesBase64: '' }) === null, 'an empty payload makes no URL');
  // Characters outside the base64 alphabet cannot have come from the encoder and would change what
  // the URL means.
  for (const bytes of ['abc"onerror=x', 'a,b', 'ab cd', '<svg>', 'a=b=c=']) {
    check(dataUrlForPayload({ mediaType: 'image/png', bytesBase64: bytes }) === null, `a payload containing ${bytes} makes no URL`);
  }

  const store = new FakeStore();
  const kernel = new CreativeDocumentKernel(createCreativeDocument('graphic', 'Raster poster', 1_700_000_000_000, 'creative_raster'));
  const registered = registerProjectBackedAsset(kernel, { name: 'ink.png', mediaType: 'image/png', bytesBase64: PIXELS, assetType: 'graphic' }, store);
  check(registered.ok, 'the fixture registers a layer source');
  if (!registered.ok) { console.error('MIO_RASTER_LAYER_RENDER_BROKEN'); process.exitCode = 1; return; }
  const document = kernel.snapshot();
  const assetId = registered.reference.id;

  // A resolvable layer is ready to draw.
  const ready = planRasterLayerSources(document, [rasterLayer('layer_a', assetId)], store);
  check(ready.length === 1 && ready[0].state === 'ready', 'a layer whose source resolves is ready to draw');
  check(ready[0].state === 'ready' && ready[0].dataUrl === `data:image/png;base64,${PIXELS}`, 'it carries the source to draw');

  // Only raster layers are planned; the renderer handles the rest.
  const mixed = planRasterLayerSources(document, [
    { id: 'layer_text', type: 'text' }, { id: 'layer_shape', type: 'shape' },
    rasterLayer('layer_a', assetId), { id: 'layer_vector', type: 'vector' },
  ], store);
  check(mixed.length === 1 && mixed[0].layerId === 'layer_a', 'only raster layers are planned');
  check(planRasterLayerSources(document, [], store).length === 0, 'no layers plan nothing');

  // Every way a layer can fail to show its pixels is named, never left as an empty area.
  const noAsset = planRasterLayerSources(document, [rasterLayer('layer_bare')], store);
  check(noAsset[0]?.state === 'unresolved' && noAsset[0].reason === 'RASTER_LAYER_HAS_NO_ASSET',
    'a raster layer with no asset is unresolved, not silently blank');
  check(noAsset[0]?.state === 'unresolved' && noAsset[0].assetId === null, 'it reports having no asset at all');

  const unknown = planRasterLayerSources(document, [rasterLayer('layer_ghost', 'creative_asset_absent')], store);
  check(unknown[0]?.state === 'unresolved' && unknown[0].reason === 'CREATIVE_ASSET_NOT_REGISTERED',
    'a layer pointing at an unregistered asset is unresolved');

  store.drop(registered.projectAssetId);
  const vanished = planRasterLayerSources(document, [rasterLayer('layer_a', assetId)], store);
  check(vanished[0]?.state === 'unresolved' && vanished[0].reason === 'PROJECT_ASSET_MISSING',
    'a layer whose payload vanished from the project is unresolved with that reason');
  check(vanished[0]?.state === 'unresolved' && vanished[0].assetId === assetId, 'the unresolved entry still names the asset it wanted');

  // A payload the store holds but whose format is not drawable must be refused at the plan stage.
  const taintedStore = new FakeStore();
  const taintedKernel = new CreativeDocumentKernel(createCreativeDocument('graphic', 'Tainted', 1, 'creative_tainted'));
  const tainted = registerProjectBackedAsset(taintedKernel, { name: 'x.png', mediaType: 'image/png', bytesBase64: PIXELS, assetType: 'graphic' }, taintedStore);
  if (tainted.ok) {
    const taintedDocument = taintedKernel.snapshot();
    // Both sides edited to agree on a format that is not drawable, so the bridge's media-type
    // comparison passes and only the allowlist stands between this and an image loader.
    const edited: CreativeDocument = { ...taintedDocument, assets: { ...taintedDocument.assets, [tainted.reference.id]: { ...taintedDocument.assets[tainted.reference.id], mediaType: 'text/html' } } };
    taintedStore.records.set(tainted.projectAssetId, { id: tainted.projectAssetId, name: 'x', data: { kind: 'MIO_CREATIVE_ASSET_PAYLOAD_V1', mediaType: 'text/html', bytesBase64: PIXELS } });
    const plan = planRasterLayerSources(edited, [rasterLayer('layer_t', tainted.reference.id)], taintedStore);
    check(plan[0]?.state === 'unresolved' && plan[0].reason === 'RASTER_LAYER_SOURCE_UNUSABLE',
      'a hand-edited document cannot make a non-image format into a layer source');
  } else check(false, 'the tainted fixture registered');

  // The renderer, asserted from source because it needs a canvas.
  const view = readSource('src/modes/graphic/GraphicStudioView.tsx');
  check(view.includes('planRasterLayerSources'), 'the view plans its raster sources');
  const branchAt = view.indexOf("layer.type === 'raster'");
  check(branchAt > -1, 'the render loop has a branch for a raster layer');
  const branch = view.slice(branchAt, view.indexOf("layer.type === 'text'", branchAt));
  check(branch.length > 200, 'the raster branch can be located');
  check(branch.includes('ctx.drawImage('), 'a decoded source is actually drawn');
  check(/state === 'unresolved'/.test(branch), 'the branch distinguishes an unresolved source');
  check(/MISSING SOURCE/.test(branch) && /strokeRect|fillText/.test(branch),
    'an unresolved source is marked on the canvas rather than left blank');
  // Decoding and loss must stay distinguishable: a still-decoding source draws nothing and returns
  // next frame, so marking it would flash a false loss at the operator.
  const drawAt = branch.indexOf('ctx.drawImage(');
  const markAt = branch.indexOf('MISSING SOURCE');
  check(drawAt > -1 && markAt > drawAt, 'the marker is the fallback, not the first thing drawn');
  check(/onerror/.test(view), 'a source that will not decode is reported');
  check(/new Image\(\)/.test(view) && /image\.src = entry\.dataUrl/.test(view), 'sources are decoded before being drawn');

  console.log(JSON.stringify({ stage: 'AC-06/assets', scenario: 'raster-layer-render',
    allowedFormats: 4, refusedFormats: 5, unresolvedReasons: 4,
    lossMarkedOnCanvas: true, rendererAssertedFromSource: true,
    pixelOutputVerified: false, appearanceVerified: false }));

  if (failures > 0) { console.error('MIO_RASTER_LAYER_RENDER_BROKEN'); process.exitCode = 1; }
  else console.log('MIO RASTER LAYER RENDER: an imported image is drawn, and a lost source is marked rather than blank');
}

main();
