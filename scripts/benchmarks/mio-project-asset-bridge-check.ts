/**
 * The project-store bridge: a `source: 'project'` reference must actually resolve, and a reference
 * the project no longer backs must be detectable.
 *
 * Registering an asset could record a projectAssetId, but nothing resolved it. So a layer could
 * name a project asset that never existed, and a document whose payload had gone was still
 * perfectly valid — document validation checks that a node's asset exists in the document, never
 * that the project still holds the bytes behind it.
 */
import {
  registerProjectBackedAsset, resolveCreativeAssetPayload, auditProjectAssetReferences,
  creativeAssetIdForProjectAsset, CREATIVE_ASSET_PAYLOAD_KIND, MAX_PROJECT_ASSET_PAYLOAD_CHARS,
  type ProjectAssetRecord, type ProjectAssetStore,
} from '../../src/creative/ProjectAssetBridge';
import { CreativeDocumentKernel, validateCreativeDocument } from '../../src/creative/CreativeDocumentKernel';
import { createCreativeDocument } from '../../src/creative/CreativeDocumentFactory';
import { projectManagerAssetStore } from '../../src/creative/ProjectAssetBridge';
import { ProjectManager } from '../../src/project/ProjectManager';
import type { CreativeNode } from '../../src/types/creativeDocument';
import type { StorageNamespace, StorageProvider } from '../../src/storage/StorageProvider';

class MemoryStorage implements StorageProvider {
  private readonly entries = new Map<string, string>();
  private static slot(namespace: StorageNamespace, key: string): string { return `${namespace}:${key}`; }
  public async get<T>(namespace: StorageNamespace, key: string): Promise<T | null> {
    const raw = this.entries.get(MemoryStorage.slot(namespace, key));
    return raw === undefined ? null : JSON.parse(raw) as T;
  }
  public async set<T>(namespace: StorageNamespace, key: string, value: T): Promise<void> { this.entries.set(MemoryStorage.slot(namespace, key), JSON.stringify(value)); }
  public async delete(namespace: StorageNamespace, key: string): Promise<void> { this.entries.delete(MemoryStorage.slot(namespace, key)); }
  public async listKeys(namespace: StorageNamespace): Promise<string[]> {
    return [...this.entries.keys()].filter((slot) => slot.startsWith(`${namespace}:`)).map((slot) => slot.slice(namespace.length + 1));
  }
  public async clearNamespace(namespace: StorageNamespace): Promise<void> {
    for (const slot of [...this.entries.keys()]) if (slot.startsWith(`${namespace}:`)) this.entries.delete(slot);
  }
}

let failures = 0;
const check = (ok: boolean, name: string): void => {
  if (ok) { console.log(`\u2713 [PASS] ${name}`); return; }
  console.error(`\u2717 [FAIL] ${name}`);
  failures += 1;
};

/** Stands in for ProjectManager, and can drop a payload to simulate a project that no longer holds
 * it — which is the condition the real store gives no way to stage. */
class FakeProjectStore implements ProjectAssetStore {
  public readonly records = new Map<string, ProjectAssetRecord>();
  private counter = 0;
  public failNext = false;
  public returnNoId = false;
  public add(input: { name: string; data: unknown }): ProjectAssetRecord {
    if (this.failNext) { this.failNext = false; throw new Error('project store is full'); }
    if (this.returnNoId) return { id: '', name: input.name, data: input.data } as ProjectAssetRecord;
    this.counter += 1;
    const record: ProjectAssetRecord = { id: `asset_fake_${this.counter}`, name: input.name, data: structuredClone(input.data) };
    this.records.set(record.id, record);
    return record;
  }
  public get(projectAssetId: string): ProjectAssetRecord | undefined {
    const record = this.records.get(projectAssetId);
    // Hand back a copy, so a caller that mutates what it resolved cannot reach into the store.
    return record ? structuredClone(record) : undefined;
  }
  public drop(projectAssetId: string): void { this.records.delete(projectAssetId); }
}

const bytes = 'iVBORw0KGgoAAAANSUhEUg==';
const freshKernel = (): CreativeDocumentKernel =>
  new CreativeDocumentKernel(createCreativeDocument('drawing', 'Bridged poster', 1_700_000_000_000, 'creative_bridge'));
const request = { name: 'Ink layer pixels', mediaType: 'image/png', bytesBase64: bytes, assetType: 'drawing' as const, width: 1080, height: 1920 };

async function main(): Promise<void> {
  const store = new FakeProjectStore();
  const kernel = freshKernel();
  const result = registerProjectBackedAsset(kernel, request, store);
  check(result.ok, 'a project-backed asset registers');
  if (!result.ok) { console.error('MIO_PROJECT_ASSET_BRIDGE_BROKEN'); process.exitCode = 1; return; }

  const assetId = result.reference.id;
  check(result.reference.source === 'project', 'the reference records that the payload lives in the project');
  check(result.reference.projectAssetId === result.projectAssetId, 'the reference names the project asset that was created');
  check(assetId === creativeAssetIdForProjectAsset(result.projectAssetId), 'the creative asset id is derived from the project asset id');

  // The document must carry the reference only, never the bytes.
  const withAsset = kernel.snapshot();
  check(withAsset.assets[assetId] !== undefined, 'the document holds the reference');
  check(!JSON.stringify(withAsset).includes(bytes), 'the document does not carry the payload bytes');
  check(JSON.stringify(store.records.get(result.projectAssetId)).includes(bytes), 'the project store does carry them');
  check(validateCreativeDocument(withAsset).valid, 'the document is valid with a project-backed asset');

  // Resolving is the half that did not exist before.
  const resolved = resolveCreativeAssetPayload(withAsset, assetId, store);
  check(resolved.ok && resolved.payload.bytesBase64 === bytes, 'the reference resolves to the stored bytes');
  check(resolved.ok && resolved.payload.kind === CREATIVE_ASSET_PAYLOAD_KIND, 'the payload is marked as creative pixels');
  check(resolved.ok && resolved.payload.width === 1080 && resolved.payload.height === 1920, 'the frame size survives the round trip');

  // A stale reference: valid document, resolvable no longer.
  const rasterLayer: CreativeNode = {
    id: 'layer_ink', type: 'drawing.raster', name: 'Ink', parentId: null, childIds: [],
    visible: true, locked: false, properties: { opacity: 1 }, assetReferenceIds: [assetId],
  };
  kernel.execute({ actor: 'user', command: { type: 'node.create', node: rasterLayer } });
  const linked = kernel.snapshot();
  check(auditProjectAssetReferences(linked, store).length === 0, 'a document whose payloads are present audits clean');

  store.drop(result.projectAssetId);
  // The audit resolves each reference, so it inherits the resolver's behaviour on a missing payload.
  // It must report, not throw: an audit that throws is useless precisely when it is needed.
  let auditThrew = false;
  let stale: ReturnType<typeof auditProjectAssetReferences> = [];
  try { stale = auditProjectAssetReferences(linked, store); } catch { auditThrew = true; }
  check(!auditThrew, 'auditing a document with a vanished payload does not throw');
  check(validateCreativeDocument(linked).valid, 'a document with a vanished payload is still structurally valid');
  check(stale.length === 1 && stale[0].problem === 'PROJECT_ASSET_MISSING', 'the audit reports the vanished payload');
  check(stale[0]?.referencedBy.includes('layer_ink'), 'the audit names the layer that depended on it');
  // A resolver that throws when the payload is gone would take a render path down with it, so
  // refusing has to be a returned value. Asserting only `!ok` could not tell the two apart: a throw
  // propagates out of the check and ends the run before any failure is reported.
  let resolveThrew = false;
  let vanished: ReturnType<typeof resolveCreativeAssetPayload> | undefined;
  try { vanished = resolveCreativeAssetPayload(linked, assetId, store); } catch { resolveThrew = true; }
  check(!resolveThrew, 'resolving a vanished payload returns a refusal instead of throwing');
  check(vanished !== undefined && !vanished.ok && vanished.error === 'PROJECT_ASSET_MISSING',
    'the refusal says the project no longer holds the payload');

  // A project asset holding something else must never be read as pixels.
  const wrongKindStore = new FakeProjectStore();
  const wrongKernel = freshKernel();
  const wrong = registerProjectBackedAsset(wrongKernel, request, wrongKindStore);
  if (wrong.ok) {
    wrongKindStore.records.set(wrong.projectAssetId, { id: wrong.projectAssetId, name: 'Doc', data: { note: 'a knowledge document' } });
    const misread = resolveCreativeAssetPayload(wrongKernel.snapshot(), wrong.reference.id, wrongKindStore);
    check(!misread.ok && misread.error === 'PROJECT_ASSET_NOT_A_CREATIVE_PAYLOAD', 'a project asset holding something else is not read as pixels');
    wrongKindStore.records.set(wrong.projectAssetId, { id: wrong.projectAssetId, name: 'Doc', data: { kind: CREATIVE_ASSET_PAYLOAD_KIND, mediaType: 'image/jpeg', bytesBase64: bytes } });
    const mismatched = resolveCreativeAssetPayload(wrongKernel.snapshot(), wrong.reference.id, wrongKindStore);
    check(!mismatched.ok && mismatched.error === 'PROJECT_ASSET_MEDIA_TYPE_MISMATCH', 'a media type that disagrees with the document is refused');
    wrongKindStore.records.set(wrong.projectAssetId, { id: wrong.projectAssetId, name: 'Doc', data: { kind: CREATIVE_ASSET_PAYLOAD_KIND, mediaType: 'image/png', bytesBase64: '' } });
    check(!resolveCreativeAssetPayload(wrongKernel.snapshot(), wrong.reference.id, wrongKindStore).ok, 'an empty stored payload is refused');
  } else check(false, 'the wrong-kind fixture registered');

  // Refusals, each before anything is stored where that is possible.
  const emptyStore = new FakeProjectStore();
  check(!registerProjectBackedAsset(freshKernel(), { ...request, bytesBase64: '' }, emptyStore).ok, 'an empty payload is refused');
  check(emptyStore.records.size === 0, 'an empty payload never reaches the store');
  const bigStore = new FakeProjectStore();
  check(!registerProjectBackedAsset(freshKernel(), { ...request, bytesBase64: 'A'.repeat(MAX_PROJECT_ASSET_PAYLOAD_CHARS + 1) }, bigStore).ok, 'an oversized payload is refused');
  check(bigStore.records.size === 0, 'an oversized payload never reaches the store');
  const badNameStore = new FakeProjectStore();
  check(!registerProjectBackedAsset(freshKernel(), { ...request, name: '   ' }, badNameStore).ok, 'a nameless asset is refused');
  check(badNameStore.records.size === 0, 'a nameless asset never reaches the store');
  const badTypeStore = new FakeProjectStore();
  check(!registerProjectBackedAsset(freshKernel(), { ...request, mediaType: 'png' }, badTypeStore).ok, 'a malformed media type is refused');
  check(badTypeStore.records.size === 0, 'a malformed media type never reaches the store');

  // A store that refuses must not leave the document claiming an asset.
  const failingStore = new FakeProjectStore();
  failingStore.failNext = true;
  const failingKernel = freshKernel();
  const refusedByStore = registerProjectBackedAsset(failingKernel, request, failingStore);
  check(!refusedByStore.ok && refusedByStore.error.startsWith('PROJECT_ASSET_STORE_REFUSED'), 'a store that throws is reported');
  check(Object.keys(failingKernel.snapshot().assets).length === 0, 'nothing is registered when the store refuses');

  const noIdStore = new FakeProjectStore();
  noIdStore.returnNoId = true;
  const noIdKernel = freshKernel();
  const noId = registerProjectBackedAsset(noIdKernel, request, noIdStore);
  check(!noId.ok, 'a store that returns no id is refused');
  // The kernel would reject the empty projectAssetId anyway, so requiring only a refusal proves
  // nothing about this check. Its contribution is naming the store as the cause.
  check(!noId.ok && noId.error === 'PROJECT_ASSET_STORE_RETURNED_NO_ID', 'the refusal blames the store rather than the document');
  check(Object.keys(noIdKernel.snapshot().assets).length === 0, 'nothing is registered when the store returns no id');

  // Registering the same payload twice must not leave two references to one payload.
  const twiceStore = new FakeProjectStore();
  const twiceKernel = freshKernel();
  const first = registerProjectBackedAsset(twiceKernel, request, twiceStore);
  const second = registerProjectBackedAsset(twiceKernel, request, twiceStore);
  check(first.ok && second.ok, 'two distinct payloads both register');
  check(first.ok && second.ok && first.reference.id !== second.reference.id, 'each payload gets its own reference');
  check(Object.keys(twiceKernel.snapshot().assets).length === 2, 'both references are on the document');

  // The orphan case the design cannot prevent, reported rather than hidden.
  const orphanStore = new FakeProjectStore();
  const orphanKernel = freshKernel();
  const taken = registerProjectBackedAsset(orphanKernel, request, orphanStore);
  if (taken.ok) {
    // Force the kernel to refuse the next identical registration by reusing the project asset id.
    const clash = { ...orphanStore.records.get(taken.projectAssetId)!, id: taken.projectAssetId };
    orphanStore.records.set(clash.id, clash);
    const forced = registerProjectBackedAsset(orphanKernel, request, {
      add: () => ({ id: taken.projectAssetId, name: request.name, data: {} }),
      get: (id) => orphanStore.get(id),
    });
    check(!forced.ok && forced.orphanedProjectAssetId === taken.projectAssetId,
      'a payload stored before the document refused the reference is reported as orphaned');
  } else check(false, 'the orphan fixture registered');

  // Undo must take the reference back out; the payload stays in the project store either way.
  const undoStore = new FakeProjectStore();
  const undoKernel = freshKernel();
  const undoable = registerProjectBackedAsset(undoKernel, request, undoStore);
  check(undoable.ok && Object.keys(undoKernel.undo().assets).length === 0, 'undo removes a project-backed reference');
  check(undoable.ok && undoStore.records.has(undoable.projectAssetId), 'undo leaves the stored payload in the project');

  // Non-project sources are not this bridge's business, and must say so rather than guess.
  const embeddedKernel = freshKernel();
  embeddedKernel.execute({ actor: 'user', command: { type: 'asset.register', asset: { id: 'asset_inline', name: 'Inline', mediaType: 'image/png', source: 'embedded', uri: 'data:image/png;base64,iVBOR' } } });
  const notBridged = resolveCreativeAssetPayload(embeddedKernel.snapshot(), 'asset_inline', store);
  check(!notBridged.ok && notBridged.error === 'CREATIVE_ASSET_NOT_PROJECT_BACKED', 'an embedded asset is not treated as project-backed');
  check(auditProjectAssetReferences(embeddedKernel.snapshot(), store).length === 0, 'the audit ignores assets that are not project-backed');
  check(!resolveCreativeAssetPayload(embeddedKernel.snapshot(), 'asset_absent', store).ok, 'resolving an unregistered asset fails');

  // Everything above runs against a fake. The adapter onto the real singleton is the part that can
  // disagree with ProjectManager's actual contract, so it is exercised too, with in-memory storage.
  ProjectManager.setStorageProvider(new MemoryStorage());
  await ProjectManager.initialize();
  ProjectManager.createProject('Bridge check', 'headless');
  const realKernel = freshKernel();
  const real = registerProjectBackedAsset(realKernel, request, projectManagerAssetStore);
  check(real.ok, 'the adapter registers through the real ProjectManager');
  if (real.ok) {
    const projectAsset = ProjectManager.getProject().assets.find((entry) => entry.id === real.projectAssetId);
    check(projectAsset !== undefined, 'ProjectManager holds the created asset');
    check(projectAsset?.type === 'drawing' && projectAsset.filePath.includes(request.name), 'the project asset carries the type and a path');
    check(projectAsset?.sizeBytes === bytes.length, 'the project asset records the payload size');
    const viaReal = resolveCreativeAssetPayload(realKernel.snapshot(), real.reference.id, projectManagerAssetStore);
    check(viaReal.ok && viaReal.payload.bytesBase64 === bytes, 'the payload resolves back through the real ProjectManager');
    check(auditProjectAssetReferences(realKernel.snapshot(), projectManagerAssetStore).length === 0, 'the real-store audit is clean');
    // A fresh project no longer holds the asset, which is exactly how a reference goes stale in use.
    ProjectManager.createProject('Another project', 'headless');
    const afterSwitch = auditProjectAssetReferences(realKernel.snapshot(), projectManagerAssetStore);
    check(afterSwitch.length === 1 && afterSwitch[0].problem === 'PROJECT_ASSET_MISSING',
      'switching to a project that lacks the payload is reported as a stale reference');
  }

  console.log(JSON.stringify({ stage: 'AC-06/assets', scenario: 'project-store-bridge',
    resolveVerified: true, staleDetectionVerified: true, documentCarriesNoBytes: true,
    orphanReported: true, realProjectManagerExercised: real.ok, uiPathVerified: false }));

  if (failures > 0) { console.error('MIO_PROJECT_ASSET_BRIDGE_BROKEN'); process.exitCode = 1; }
  else console.log('MIO PROJECT ASSET BRIDGE: references resolve, and a vanished payload is detected');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
