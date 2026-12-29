/**
 * Putting the audit in front of the operator.
 *
 * The audit ran on open but only reached the activity log, so a poster could show raster layers
 * whose pixels were gone with nothing on screen to say so. The hazard is the same one that shaped
 * the audit itself: a missing source and an unverifiable one must not look alike, because one is a
 * loss to act on and the other is an absence of knowledge.
 *
 * Every decision about what to say is in describeAssetAudit, so it is checked without a renderer.
 * The component and its placement are asserted from source.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describeAssetAudit, type StaleAssetReference, type WorkspaceAssetAudit } from '../../src/creative/ProjectAssetBridge';

let failures = 0;
const check = (ok: boolean, name: string): void => {
  if (ok) { console.log(`\u2713 [PASS] ${name}`); return; }
  console.error(`\u2717 [FAIL] ${name}`);
  failures += 1;
};
const readSource = (relativePath: string): string =>
  fs.readFileSync(path.resolve(relativePath), 'utf8').replace(/\r\n/g, '\n');

const stale = (assetId: string, referencedBy: string[]): StaleAssetReference =>
  ({ assetId, projectAssetId: `project_${assetId}`, problem: 'PROJECT_ASSET_MISSING', referencedBy });

function main(): void {
  // Silence, and the two different reasons for it.
  check(describeAssetAudit({ checked: true, reason: null, stale: [] }) === null,
    'a clean audit says nothing');
  check(describeAssetAudit({ checked: false, reason: 'NOT_INITIALIZED', stale: [] }) === null,
    'a still-loading project says nothing, because it resolves on its own');
  check(describeAssetAudit(undefined) === null, 'a workspace with no audit yet says nothing');

  // An unavailable store does not resolve on its own, so it must always be visible.
  const unverified = describeAssetAudit({ checked: false, reason: 'UNAVAILABLE', stale: [] });
  check(unverified !== null, 'an unavailable project store is always reported');
  check(unverified?.tone === 'unverified', 'it is reported as unverified, not as a loss');
  check(/cannot tell|could not be verified/i.test(`${unverified?.headline} ${unverified?.detail}`),
    'it says the state is unknown');
  // The precise failure this guards: telling someone their work is gone when it may be fine.
  check(!/missing from the project|lost|gone/i.test(unverified?.headline ?? ''),
    'an unverified audit never claims anything is missing');
  check(/Nothing is reported as lost/i.test(unverified?.detail ?? ''),
    'it states outright that no loss is being claimed');

  // A real loss.
  const one = describeAssetAudit({ checked: true, reason: null, stale: [stale('asset_ink', ['layer_ink'])] });
  check(one?.tone === 'missing', 'a vanished source is reported as missing');
  check(one?.headline.includes('1 layer source missing'), 'one loss is phrased in the singular');
  check(one?.detail.includes('asset_ink') && one.detail.includes('layer_ink'),
    'the detail names the source and the layer that used it');

  const two = describeAssetAudit({ checked: true, reason: null, stale: [stale('asset_a', ['layer_a']), stale('asset_b', ['layer_b', 'layer_c'])] });
  check(two?.headline.includes('2 layer sources missing'), 'several losses are phrased in the plural');
  check(two?.detail.includes('layer_b, layer_c'), 'every dependent layer is named');

  // A registered-but-unused source that has vanished is still worth saying, and must not claim a
  // layer that does not exist.
  const orphan = describeAssetAudit({ checked: true, reason: null, stale: [stale('asset_spare', [])] });
  check(orphan?.tone === 'missing' && orphan.detail.includes('unused'),
    'a vanished source no layer uses is reported as unused rather than attributed to a layer');

  // The two tones must be distinguishable by a caller, which is what lets the UI style them apart.
  check(one?.tone !== unverified?.tone, 'a loss and an unverified state are different tones');

  // The component: it renders the description and decides nothing itself.
  const component = readSource('src/components/creative/CreativeAssetAuditNotice.tsx');
  check(component.includes('describeAssetAudit'), 'the notice component uses the shared description');
  check(/if \(!notice\) return null;/.test(component), 'it renders nothing when there is nothing to say');
  check(/tone === 'missing'/.test(component), 'it distinguishes the two tones');
  // The styling claim has to be checked inside the className attribute. A looser pattern for "a
  // conditional on `missing` exists somewhere" is satisfied by the icon ternary, so it stayed true
  // when both tones were given one identical style — the distinction the notice depends on.
  const classStart = component.indexOf('className={`', component.indexOf('role="status"'));
  const classEnd = component.indexOf('`}', classStart);
  check(classStart > -1 && classEnd > classStart, 'the notice className can be located');
  const classAttr = component.slice(classStart, classEnd);
  check(/missing\s*\?/.test(classAttr), 'the notice styling itself branches on the tone');
  check(/amber/.test(classAttr), 'the missing tone carries its own colour');
  check(/role="status"/.test(component), 'the notice is exposed to assistive technology');
  // The headline and detail must both be rendered, or the detail naming the layers is lost.
  check(component.includes('{notice.headline}') && component.includes('{notice.detail}'),
    'both the headline and the detail are rendered');

  // Placement: in the shared toolbar, so every creative studio reports it, not only one view.
  const toolbar = readSource('src/components/creative/CreativeWorkspaceToolbar.tsx');
  check(toolbar.includes('<CreativeAssetAuditNotice'), 'the shared toolbar renders the notice');
  check(/audit=\{workspace\.assetAudit\}/.test(toolbar), 'it is given the workspace audit');
  check(/'save' \| 'assetAudit'>/.test(toolbar) || /assetAudit'>/.test(toolbar),
    'the toolbar accepts assetAudit on the workspace it is handed');

  // Every creative studio must actually get it, which is the point of putting it in the toolbar.
  const studios = ['drawing/DrawingStudioView', 'graphic/GraphicStudioView', 'music/MusicStudioView',
    'sfx/SFXStudioView', 'studio3d/Studio3DView'];
  for (const studio of studios) {
    const candidates = [`src/modes/${studio}.tsx`];
    const found = candidates.find((candidate) => fs.existsSync(path.resolve(candidate)));
    check(found !== undefined && readSource(found).includes('<CreativeWorkspaceToolbar workspace={workspace}'),
      `${studio.split('/')[1]} passes the whole workspace to the toolbar, so it inherits the notice`);
  }

  console.log(JSON.stringify({ stage: 'AC-06/assets', scenario: 'asset-audit-notice',
    tones: 2, silentCases: 3, sharedAcrossStudios: true,
    decisionTestedHeadlessly: true, renderVerified: false }));

  if (failures > 0) { console.error('MIO_ASSET_AUDIT_NOTICE_BROKEN'); process.exitCode = 1; }
  else console.log('MIO ASSET AUDIT NOTICE: a lost source is visible, and an unknown one is not called lost');
}

main();
