/**
 * Telling the operator their layer sources are gone — and never telling them so wrongly.
 *
 * The audit existed and was tested, but nothing called it, so a poster opened with its raster
 * layers silently unbacked. Wiring it in has one hazard that outweighs the gap it closes:
 * ProjectManager starts with an empty runtime project, so auditing too early reports every payload
 * as missing. A false "your pixels are gone" is worse than no report at all, and most of what
 * follows is about that.
 */
import fs from 'node:fs';
import path from 'node:path';
import { auditWorkspaceAssets, registerProjectBackedAsset, type ProjectAssetRecord, type ProjectAssetStore } from '../../src/creative/ProjectAssetBridge';
import { CreativeDocumentKernel } from '../../src/creative/CreativeDocumentKernel';
import { createCreativeDocument } from '../../src/creative/CreativeDocumentFactory';
import type { CreativeNode } from '../../src/types/creativeDocument';

let failures = 0;
const check = (ok: boolean, name: string): void => {
  if (ok) { console.log(`\u2713 [PASS] ${name}`); return; }
  console.error(`\u2717 [FAIL] ${name}`);
  failures += 1;
};

/** A Windows checkout is CRLF while CI on Linux is LF, so source assertions normalize. */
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
  public get(projectAssetId: string): ProjectAssetRecord | undefined {
    const record = this.records.get(projectAssetId);
    return record ? structuredClone(record) : undefined;
  }
  public drop(projectAssetId: string): void { this.records.delete(projectAssetId); }
}

function main(): void {
  const store = new FakeStore();
  const kernel = new CreativeDocumentKernel(createCreativeDocument('drawing', 'Audited poster', 1_700_000_000_000, 'creative_audit'));
  const registered = registerProjectBackedAsset(kernel, { name: 'Ink pixels', mediaType: 'image/png', bytesBase64: 'iVBORw0KGgo=', assetType: 'drawing' }, store);
  check(registered.ok, 'the fixture registers a project-backed asset');
  if (!registered.ok) { console.error('MIO_WORKSPACE_ASSET_AUDIT_BROKEN'); process.exitCode = 1; return; }

  const layer: CreativeNode = {
    id: 'layer_ink', type: 'drawing.raster', name: 'Ink', parentId: null, childIds: [],
    visible: true, locked: false, properties: { opacity: 1 }, assetReferenceIds: [registered.reference.id],
  };
  kernel.execute({ actor: 'user', command: { type: 'node.create', node: layer } });
  const document = kernel.snapshot();

  // With the store ready and the payload present, nothing is reported.
  const clean = auditWorkspaceAssets(document, 'READY', store);
  check(clean.checked && clean.stale.length === 0, 'a backed workspace audits clean and says it was checked');

  // With the payload gone, the loss is established.
  store.drop(registered.projectAssetId);
  const lost = auditWorkspaceAssets(document, 'READY', store);
  check(lost.checked && lost.stale.length === 1, 'a vanished payload is reported once the store is ready');
  check(lost.stale[0]?.referencedBy.includes('layer_ink'), 'the report names the layer whose source is gone');

  // The hazard: before the project has loaded, the same document must NOT be called broken. The
  // payload is dropped here, so a readiness check that leaked through would report a loss.
  for (const readiness of ['NOT_INITIALIZED', 'UNAVAILABLE'] as const) {
    const unchecked = auditWorkspaceAssets(document, readiness, store);
    check(!unchecked.checked, `an audit with the store ${readiness} reports that it did not check`);
    check(unchecked.reason === readiness, `the unchecked audit says why: ${readiness}`);
    check(unchecked.stale.length === 0, `an unchecked audit asserts no losses (${readiness})`);
  }

  // The trap this shape exists to avoid: an unchecked audit and a clean one both have an empty
  // list, so `stale.length === 0` alone cannot distinguish "nothing wrong" from "never looked".
  const notLooked = auditWorkspaceAssets(document, 'NOT_INITIALIZED', store);
  check(notLooked.stale.length === clean.stale.length && notLooked.checked !== clean.checked,
    'an unchecked audit is distinguishable from a clean one only by `checked`, not by the list');

  // A store that is ready but genuinely empty is a real loss, not a readiness problem: the whole
  // point of the readiness flag is that it is the caller who knows which case this is.
  const emptyButReady = auditWorkspaceAssets(document, 'READY', new FakeStore());
  check(emptyButReady.checked && emptyButReady.stale.length === 1, 'a ready but empty store is reported as a loss');

  // Now the wiring, which needs a renderer to run and so is asserted against the source.
  const hook = readSource('src/creative/useCreativeStudioDocument.ts');
  check(hook.includes('auditWorkspaceAssets'), 'the workspace hook calls the audit');
  check(/assetAudit/.test(hook) && /return \{[^}]*assetAudit/.test(hook), 'the hook exposes the audit result to the view');
  check(/ProjectManager\.isInitialized\(\)\s*\?\s*'READY'/.test(hook),
    'readiness is taken from ProjectManager rather than assumed');
  check(/projectStoreUnavailableRef\.current\s*\?\s*'UNAVAILABLE'/.test(hook),
    'a failed project store is reported as unavailable, not as a missing payload');
  check(/scope\s*===\s*'PROJECT'/.test(hook), 'only a project-scoped storage error marks the store unavailable');
  check(/eventBus\.on\('PROJECT_UPDATED'/.test(hook),
    're-audits when the project loads, so an early open stops reporting NOT_INITIALIZED');
  // The emit must be gated on `checked`, or an unchecked audit could announce a loss.
  check(/if\s*\(audit\.checked\s*&&\s*audit\.stale\.length\s*>\s*0\)\s*eventBus\.emit/.test(hook),
    'a loss is announced only when the audit actually established one');
  // Opening must not be blocked: the document is valid and the operator should see their work.
  //
  // Anchoring this region needs care. A previous version started the slice at the first mention of
  // auditWorkspaceAssets minus a margin, which lands on the import near the top of the file and goes
  // negative, and a negative start makes slice count from the END — so the region examined was an
  // unrelated tail and the assertions below passed no matter what the hook did. The anchors are now
  // exact, and their presence is asserted, so a rename fails here instead of quietly passing.
  const auditStart = hook.indexOf('const run = (): void => {');
  const auditEnd = hook.indexOf('const setState');
  check(auditStart > -1 && auditEnd > auditStart, 'the audit effect can be located in the hook');
  const auditBlock = hook.slice(auditStart, auditEnd);
  check(auditBlock.includes('auditWorkspaceAssets') && auditBlock.includes('setAssetAudit'),
    'the located region is the audit effect');
  check(!/setStatus\('ERROR'\)/.test(auditBlock), 'a stale source does not put the workspace into an error state');
  check(!/setStatus\(/.test(auditBlock), 'the audit does not change the workspace status at all');
  check(!/throw /.test(auditBlock), 'the audit path does not throw in the workspace');

  console.log(JSON.stringify({ stage: 'AC-06/assets', scenario: 'workspace-asset-audit',
    readinessStates: 3, falseAlarmGuarded: true, openingNeverBlocked: true,
    hookWiringAssertedFromSource: true, uiRenderVerified: false }));

  if (failures > 0) { console.error('MIO_WORKSPACE_ASSET_AUDIT_BROKEN'); process.exitCode = 1; }
  else console.log('MIO WORKSPACE ASSET AUDIT: a missing source is reported, and an unloaded project is not');
}

main();
