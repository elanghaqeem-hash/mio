/**
 * Asset registration: a layer whose pixels live in an asset must be persistable.
 *
 * CreativeDocument.assets was declared, and node.assetReferenceIds was validated against it, but no
 * command could put an asset in a document — nothing in the codebase wrote that map. So a hand-drawn
 * raster layer could reference an asset that could never exist, and the document was invalid the
 * moment the reference was added. These assertions cover the three commands that close that gap,
 * their undo, and the rules that stop a reference from dangling.
 */
import { CreativeDocumentKernel, validateCreativeDocument, MAX_EMBEDDED_ASSET_CHARS } from '../../src/creative/CreativeDocumentKernel';
import { createCreativeDocument } from '../../src/creative/CreativeDocumentFactory';
import { CreativeDocumentRepository } from '../../src/creative/CreativeDocumentRepository';
import type { CreativeAssetReference, CreativeDocument, CreativeNode } from '../../src/types/creativeDocument';
import type { StorageNamespace, StorageProvider } from '../../src/storage/StorageProvider';

let failures = 0;
const check = (ok: boolean, name: string): void => {
  if (ok) { console.log(`\u2713 [PASS] ${name}`); return; }
  console.error(`\u2717 [FAIL] ${name}`);
  failures += 1;
};
const refused = (run: () => void, name: string): string => {
  try { run(); check(false, name); return ''; }
  catch (error) { check(true, name); return error instanceof Error ? error.message : String(error); }
};

/** Text-backed, so a round trip cannot pass by handing back the same object reference. */
class MemoryStorage implements StorageProvider {
  private readonly entries = new Map<string, string>();
  private static slot(namespace: StorageNamespace, key: string): string { return `${namespace}:${key}`; }
  public async get<T>(namespace: StorageNamespace, key: string): Promise<T | null> {
    const raw = this.entries.get(MemoryStorage.slot(namespace, key));
    return raw === undefined ? null : JSON.parse(raw) as T;
  }
  public async set<T>(namespace: StorageNamespace, key: string, value: T): Promise<void> {
    this.entries.set(MemoryStorage.slot(namespace, key), JSON.stringify(value));
  }
  public async delete(namespace: StorageNamespace, key: string): Promise<void> { this.entries.delete(MemoryStorage.slot(namespace, key)); }
  public async listKeys(namespace: StorageNamespace): Promise<string[]> {
    return [...this.entries.keys()].filter((slot) => slot.startsWith(`${namespace}:`)).map((slot) => slot.slice(namespace.length + 1));
  }
  public async clearNamespace(namespace: StorageNamespace): Promise<void> {
    for (const slot of [...this.entries.keys()]) if (slot.startsWith(`${namespace}:`)) this.entries.delete(slot);
  }
}

const pixels: CreativeAssetReference = {
  id: 'asset_strokes', name: 'Hand drawn strokes', mediaType: 'image/png',
  source: 'embedded', uri: 'data:image/png;base64,iVBORw0KGgo=',
};
const rasterLayer: CreativeNode = {
  id: 'layer_raster', type: 'drawing.raster', name: 'Ink', parentId: null, childIds: [],
  visible: true, locked: false, properties: { opacity: 1 }, assetReferenceIds: ['asset_strokes'],
};

const freshPoster = (): CreativeDocumentKernel =>
  new CreativeDocumentKernel(createCreativeDocument('drawing', 'Asset poster', 1_700_000_000_000, 'creative_assets'));

async function main(): Promise<void> {
  // The gap itself: a layer that references an asset is invalid until the asset can be registered.
  const danglingDoc: CreativeDocument = { ...createCreativeDocument('drawing', 'Dangling', 1, 'creative_dangling') };
  danglingDoc.nodes[rasterLayer.id] = { ...rasterLayer };
  danglingDoc.rootNodeIds = [rasterLayer.id];
  check(!validateCreativeDocument(danglingDoc).valid, 'a layer referencing an unregistered asset is invalid');

  const kernel = freshPoster();
  kernel.execute({ actor: 'user', command: { type: 'asset.register', asset: pixels } });
  const registered = kernel.execute({ actor: 'user', command: { type: 'node.create', node: rasterLayer } });
  check(registered.assets.asset_strokes?.uri === pixels.uri, 'a registered asset is stored on the document');
  check(validateCreativeDocument(registered).valid, 'a raster layer with its asset registered is valid');
  // Comparing against a snapshot cannot detect aliasing, because snapshot() clones the whole
  // document and so always returns a different object. The caller's record has to be mutated after
  // registration and the document checked for the change.
  const aliasKernel = freshPoster();
  const callerOwned = { ...pixels };
  aliasKernel.execute({ actor: 'user', command: { type: 'asset.register', asset: callerOwned } });
  callerOwned.name = 'Mutated after registration';
  check(aliasKernel.snapshot().assets.asset_strokes.name === pixels.name,
    'mutating the caller\'s record after registration does not reach into the document');

  // The register command must be recorded like any other, or it cannot be replayed or audited.
  check(registered.operations.some((entry) => entry.command.type === 'asset.register'),
    'registering an asset is recorded in the operation log');
  check(registered.revision >= 2, 'registering an asset advances the revision');

  // Persistence is the whole point: the asset must survive a save and load through text.
  const repository = new CreativeDocumentRepository(new MemoryStorage());
  await repository.save(registered);
  const reloaded = await repository.load(registered.id);
  check(reloaded?.assets.asset_strokes?.uri === pixels.uri, 'the asset survives a save and load');
  check(JSON.stringify(reloaded) === JSON.stringify(registered), 'the reloaded document is identical');

  // Undo must take the asset back out, and redo must put it back.
  const undoKernel = freshPoster();
  undoKernel.execute({ actor: 'user', command: { type: 'asset.register', asset: pixels } });
  check(Object.keys(undoKernel.undo().assets).length === 0, 'undo removes a registered asset');
  check(undoKernel.redo().assets.asset_strokes?.uri === pixels.uri, 'redo restores it');

  // Updating a field, and undoing that update, including a field the update added.
  const updateKernel = freshPoster();
  updateKernel.execute({ actor: 'user', command: { type: 'asset.register', asset: pixels } });
  const renamed = updateKernel.execute({ actor: 'user', command: { type: 'asset.update', assetId: pixels.id, changes: { name: 'Renamed ink', metadata: { dpi: 300 } } } });
  check(renamed.assets.asset_strokes.name === 'Renamed ink', 'an asset field can be updated');
  check((renamed.assets.asset_strokes.metadata as { dpi?: number })?.dpi === 300, 'an update can add a field');
  const unrenamed = updateKernel.undo();
  check(unrenamed.assets.asset_strokes.name === pixels.name, 'undo restores the previous name');
  check(unrenamed.assets.asset_strokes.metadata === undefined,
    'undo removes a field the update added rather than leaving it behind');

  // Removal, and its inverse.
  const removeKernel = freshPoster();
  removeKernel.execute({ actor: 'user', command: { type: 'asset.register', asset: pixels } });
  check(Object.keys(removeKernel.execute({ actor: 'user', command: { type: 'asset.remove', assetId: pixels.id } }).assets).length === 0,
    'an unreferenced asset can be removed');
  check(removeKernel.undo().assets.asset_strokes?.uri === pixels.uri, 'undo restores a removed asset in full');

  // Fail closed: removing an asset a layer still uses would leave a dangling reference.
  const heldKernel = freshPoster();
  heldKernel.execute({ actor: 'user', command: { type: 'asset.register', asset: pixels } });
  heldKernel.execute({ actor: 'user', command: { type: 'node.create', node: rasterLayer } });
  const message = refused(() => heldKernel.execute({ actor: 'user', command: { type: 'asset.remove', assetId: pixels.id } }),
    'removing an asset a layer still references is refused');
  // Safety here comes from the post-apply validation, which rejects the dangling reference and
  // rolls the command back on its own. The explicit guard exists for the message, so asserting
  // that the layer is merely mentioned proves nothing: the validation error names it too. This
  // requires the guard's own wording, which is the only thing the guard actually adds.
  check(message.includes('is still referenced by') && message.includes('layer_raster'),
    'the refusal explains that a layer still holds it, rather than falling back to a validation error');
  check(heldKernel.snapshot().assets.asset_strokes !== undefined, 'the refused removal left the asset in place');
  check(validateCreativeDocument(heldKernel.snapshot()).valid, 'the document is still valid after the refusal');

  // Deleting the layer frees the asset, which must then be removable.
  heldKernel.execute({ actor: 'user', command: { type: 'node.delete', nodeId: rasterLayer.id } });
  check(Object.keys(heldKernel.execute({ actor: 'user', command: { type: 'asset.remove', assetId: pixels.id } }).assets).length === 0,
    'once no layer references it, the asset can be removed');

  // Malformed records are refused, each for its own reason.
  const bad: Array<[string, CreativeAssetReference]> = [
    ['no name', { ...pixels, name: '  ' }],
    ['no media type', { ...pixels, mediaType: 'png' }],
    ['an unknown source', { ...pixels, source: 'magic' as CreativeAssetReference['source'] }],
    ['a project source with no projectAssetId', { ...pixels, source: 'project', uri: undefined }],
    ['an embedded source with no data URI', { ...pixels, source: 'embedded', uri: 'https://example.invalid/a.png' }],
    ['an external source with no uri', { ...pixels, source: 'external', uri: '' }],
    ['an empty id', { ...pixels, id: '' }],
    ['an oversized embedded payload', { ...pixels, uri: `data:image/png;base64,${'A'.repeat(MAX_EMBEDDED_ASSET_CHARS)}` }],
  ];
  for (const [label, asset] of bad) {
    const kernelForCase = freshPoster();
    const reason = refused(() => kernelForCase.execute({ actor: 'user', command: { type: 'asset.register', asset } }), `registering an asset with ${label} is refused`);
    check(Object.keys(kernelForCase.snapshot().assets).length === 0, `nothing is stored after refusing ${label}`);
    // As with removal, the rollback is the validator's doing. The check inside the command exists so
    // the caller learns which field is wrong, so the stated reason is what has to be asserted.
    check(reason.startsWith('Asset registration rejected:'), `refusing ${label} says which field is wrong`);
  }

  // The key and the record must agree, or a lookup by key reaches a different asset than a scan.
  const mismatched = createCreativeDocument('drawing', 'Mismatch', 1, 'creative_mismatch');
  mismatched.assets.asset_a = { ...pixels, id: 'asset_b' };
  check(!validateCreativeDocument(mismatched).valid, 'an asset stored under a mismatched key is invalid');

  // A duplicate registration must not silently overwrite the stored pixels.
  const dupKernel = freshPoster();
  dupKernel.execute({ actor: 'user', command: { type: 'asset.register', asset: pixels } });
  refused(() => dupKernel.execute({ actor: 'user', command: { type: 'asset.register', asset: { ...pixels, name: 'Impostor' } } }),
    'registering the same asset id twice is refused');
  check(dupKernel.snapshot().assets.asset_strokes.name === pixels.name, 'the original asset survives a duplicate registration');

  refused(() => freshPoster().execute({ actor: 'user', command: { type: 'asset.update', assetId: 'asset_absent', changes: { name: 'x' } } }),
    'updating an asset that does not exist is refused');
  refused(() => freshPoster().execute({ actor: 'user', command: { type: 'asset.remove', assetId: 'asset_absent' } }),
    'removing an asset that does not exist is refused');
  refused(() => freshPoster().execute({ actor: 'user', command: { type: 'asset.update', assetId: pixels.id, changes: { mediaType: 'nope' } } }),
    'an update that would make the record invalid is refused');

  // An orphan is reported, not rejected: a source may be registered before a layer uses it.
  const orphanKernel = freshPoster();
  const orphan = validateCreativeDocument(orphanKernel.execute({ actor: 'user', command: { type: 'asset.register', asset: pixels } }));
  check(orphan.valid, 'an asset no layer references yet is still valid');
  check(orphan.warnings.some((entry) => entry.includes('asset_strokes')), 'an unreferenced asset is reported as a warning');

  // A batch must be atomic: a bad asset must not leave the good one behind.
  const batchKernel = freshPoster();
  refused(() => batchKernel.execute({ actor: 'user', command: { type: 'batch', commands: [
    { type: 'asset.register', asset: pixels },
    { type: 'asset.register', asset: { ...pixels, id: 'asset_bad', mediaType: 'nope' } },
  ] } }), 'a batch containing an invalid asset is refused');
  check(Object.keys(batchKernel.snapshot().assets).length === 0, 'the refused batch registered neither asset');

  console.log(JSON.stringify({ stage: 'AC-06/assets', scenario: 'asset-registration',
    commands: ['asset.register', 'asset.update', 'asset.remove'],
    undoVerified: true, persistenceVerified: true, danglingRefusalVerified: true,
    malformedCases: bad.length, projectStoreBridged: false, uiPathVerified: false }));

  if (failures > 0) { console.error('MIO_ASSET_REGISTRATION_BROKEN'); process.exitCode = 1; }
  else console.log('MIO ASSET REGISTRATION: a raster layer can own its pixels, and they persist');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
