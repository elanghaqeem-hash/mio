/**
 * AC-06 — "Desain dan gambar. Buat poster dengan gambar tangan, vektor dan teks. Ubah satu
 * lapisan, ekspor, buka kembali dan periksa tampilan."
 *
 * This covers the part of that scenario that is data, not pixels: build a poster with three
 * layers, change one, persist it, reopen it, and require every layer to come back unchanged.
 * Silent loss on a save/load round trip is exactly what a visual check by eye is worst at
 * catching, so it is worth asserting directly.
 *
 * It does NOT cover the whole scenario, and does not pretend to:
 *   - "gambar tangan" as real input needs a pointer device and the renderer.
 *   - "ekspor" has no reachable implementation (see the stage document); nothing is exported here.
 *   - "periksa tampilan" needs rendering and a human eye.
 * AC-06 therefore remains BLOCKED. This is evidence for one property inside it, nothing more.
 */
import { createCreativeDocument } from '../../src/creative/CreativeDocumentFactory';
import { CreativeDocumentKernel } from '../../src/creative/CreativeDocumentKernel';
import { CreativeDocumentRepository } from '../../src/creative/CreativeDocumentRepository';
import type { StorageNamespace, StorageProvider } from '../../src/storage/StorageProvider';
import type { CreativeDocument, CreativeNode } from '../../src/types/creativeDocument';

let failures = 0;
const check = (ok: boolean, name: string): void => {
  if (ok) { console.log(`\u2713 [PASS] ${name}`); return; }
  console.error(`\u2717 [FAIL] ${name}`);
  failures += 1;
};

class MemoryStorage implements StorageProvider {
  private readonly data = new Map<string, string>();
  private at(namespace: StorageNamespace, key: string): string { return `${namespace}::${key}`; }
  // Values are stored as text, as a real backing store would, so a round trip cannot pass by
  // handing back the very same object reference.
  async get<T>(namespace: StorageNamespace, key: string): Promise<T | null> {
    const raw = this.data.get(this.at(namespace, key));
    return raw === undefined ? null : JSON.parse(raw) as T;
  }
  async set<T>(namespace: StorageNamespace, key: string, value: T): Promise<void> {
    this.data.set(this.at(namespace, key), JSON.stringify(value));
  }
  async delete(namespace: StorageNamespace, key: string): Promise<void> { this.data.delete(this.at(namespace, key)); }
  async listKeys(namespace: StorageNamespace): Promise<string[]> {
    return [...this.data.keys()].filter(k => k.startsWith(`${namespace}::`)).map(k => k.slice(namespace.length + 2));
  }
  async clearNamespace(namespace: StorageNamespace): Promise<void> {
    for (const k of await this.listKeys(namespace)) await this.delete(namespace, k);
  }
}

const layer = (id: string, type: string, name: string, properties: Record<string, unknown>): CreativeNode =>
  ({ id, type, name, parentId: null, childIds: [], visible: true, locked: false, properties });

// A poster: a hand-drawn raster layer, a vector layer and a text layer.
const strokes = [
  { x: [12, 48, 96, 150], y: [20, 64, 70, 24], pressure: [0.2, 0.8, 0.6, 0.1] },
  { x: [160, 180], y: [90, 140], pressure: [0.5, 0.5] },
];
const drawingLayer = layer('layer_draw', 'drawing.raster', 'Hand drawing', {
  blendMode: 'normal', opacity: 1, width: 1080, height: 1920, strokes,
});
const vectorLayer = layer('layer_vector', 'vector.path', 'Vector shapes', {
  blendMode: 'multiply', opacity: 0.75,
  paths: [{ d: 'M0 0 L100 0 L100 100 Z', fill: '#00e5ff', stroke: null, strokeWidth: 0 }],
});
const textLayer = layer('layer_text', 'text.block', 'Headline', {
  blendMode: 'normal', opacity: 1, text: 'MIO — Poster Uji', fontFamily: 'Inter',
  fontSize: 96, letterSpacing: -2, align: 'center', color: '#ffffff',
});

async function main(): Promise<void> {
  const storage = new MemoryStorage();
  const repository = new CreativeDocumentRepository(storage);

  const kernel = new CreativeDocumentKernel(createCreativeDocument('graphic', 'Poster AC-06', 1_700_000_000_000, 'creative_ac06'));
  for (const node of [drawingLayer, vectorLayer, textLayer]) {
    kernel.execute({ actor: 'user', command: { type: 'node.create', node } });
  }
  const built = kernel.snapshot();
  check(built.rootNodeIds.length === 3, 'the poster holds three layers');
  check(built.kind === 'graphic', 'the poster is a graphic document');
  check(['drawing.raster', 'vector.path', 'text.block'].every(type => Object.values(built.nodes).some(n => n.type === type)),
    'hand drawing, vector and text layers coexist in one document');

  // "Ubah satu lapisan": change the vector layer only.
  const revisionBefore = built.revision;
  kernel.execute({ actor: 'user', command: { type: 'node.update', nodeId: 'layer_vector',
    changes: { name: 'Vector shapes (revised)', properties: { ...vectorLayer.properties, opacity: 0.4 } } } });
  const changed = kernel.snapshot();
  check(changed.revision > revisionBefore, 'changing a layer advances the revision');
  check(changed.nodes.layer_vector.properties.opacity === 0.4, 'the changed layer carries the new value');
  check(changed.nodes.layer_draw.properties.opacity === 1 && changed.nodes.layer_text.properties.opacity === 1,
    'changing one layer leaves the other two untouched');

  // "Buka kembali": persist and reopen.
  await repository.save(changed);
  const reopened = await repository.load(changed.id);
  check(reopened !== null, 'the poster reopens from storage');
  check(JSON.stringify(reopened) === JSON.stringify(changed),
    'the reopened poster is identical to the saved one');
  check(reopened !== null && (reopened.nodes.layer_draw.properties.strokes as unknown[])?.length === strokes.length,
    'every hand-drawn stroke survives the round trip');
  check(reopened !== null && reopened.rootNodeIds.join(',') === changed.rootNodeIds.join(','),
    'layer order survives the round trip');
  check(reopened !== null && reopened.operations.length === changed.operations.length,
    'the operation history survives the round trip');
  check((await repository.listIds()).includes(changed.id), 'the poster is listed in the document index');

  // Recovery is the other way a poster is reopened: after a crash, not a clean save.
  await repository.saveRecovery(changed);
  const recovered = await repository.loadRecovery(changed.id);
  check(recovered !== null && JSON.stringify(recovered.document) === JSON.stringify(changed),
    'the autosaved recovery copy reopens identically');

  // Undo must restore the previous layer state, and that state must still persist.
  const undone = kernel.undo('user');
  check(undone.nodes.layer_vector.properties.opacity === 0.75, 'undo restores the previous layer value');
  await repository.save(undone);
  const reopenedUndone = await repository.load(undone.id);
  check(reopenedUndone !== null && reopenedUndone.nodes.layer_vector.properties.opacity === 0.75,
    'the undone state reopens as the undone state');

  // An asset-referencing layer cannot be persisted, because nothing populates document.assets.
  // Asserting the behaviour that exists, not the one AC-06 wants: this is the gap, held in place.
  const withAsset: CreativeDocument = { ...changed,
    nodes: { ...changed.nodes, layer_draw: { ...changed.nodes.layer_draw, assetReferenceIds: ['asset_scan_01'] } } };
  let refused = false;
  try { await repository.save(withAsset); } catch { refused = true; }
  check(refused, 'a layer referencing an unregistered asset is refused on save');

  // Reopening must also refuse a stored poster that has been corrupted or tampered with since it
  // was written. Saving cannot produce this, so it is written straight into the store: without it
  // the load-side validation could be deleted and every assertion above would still pass.
  const corrupted: CreativeDocument = { ...changed,
    id: 'creative_ac06_corrupt',
    rootNodeIds: [...changed.rootNodeIds, 'layer_missing'] };
  await storage.set('creative', `document:${corrupted.id}`, corrupted);
  let refusedCorrupt = false;
  try { await repository.load(corrupted.id); } catch { refusedCorrupt = true; }
  check(refusedCorrupt, 'a stored poster whose layer went missing is refused on reopen');

  console.log(JSON.stringify({ stage: 'AC-06', scenario: 'poster-layer-roundtrip',
    layers: built.rootNodeIds.length, strokes: strokes.length,
    roundTripIdentical: JSON.stringify(reopened) === JSON.stringify(changed),
    assetRegistrationAvailable: false, exportVerified: false,
    appearanceVerified: false, uiPathVerified: false, acceptance: 'BLOCKED' }));

  if (failures > 0) {
    console.error('MIO_AC06_POSTER_ROUNDTRIP_BROKEN');
    process.exitCode = 1;
  } else {
    console.log('MIO AC-06 PARTIAL: poster layers survive change, save and reopen; export and appearance remain UNVERIFIED');
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
