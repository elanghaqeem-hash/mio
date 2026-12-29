/** M-3.01 / AC-02 / AC-16: the memory layers must stay apart. Project memory is per project,
 * a deleted item does not come back, a store with no record loads as empty rather than keeping
 * whatever was already in memory, and long-term memory needs the user's approval.
 *
 * In-process only, against an isolated storage provider. Not the UI, not semantic retrieval
 * quality, and not a real restart.
 */
import assert from 'node:assert/strict';
import { MemoryContextManager } from '../../src/memory/MemoryContextManager';
import { MioMemoryManager } from '../../src/security/MemoryManager';
import { InMemoryStorageProvider } from '../../src/storage/InMemoryStorageProvider';

const PROJECT_A = 'project-alpha';
const PROJECT_B = 'project-beta';

async function main(): Promise<void> {
  const store = new InMemoryStorageProvider();
  MemoryContextManager.setStorageProvider(store);
  MioMemoryManager.setStorageProvider(store);
  await MioMemoryManager.initialize();
  await MemoryContextManager.initializeProject(PROJECT_A);
  await MemoryContextManager.initializeProject(PROJECT_B);

  // --- project memory stays within its project ---
  const inA = await MemoryContextManager.addProjectMemory({
    projectId: PROJECT_A, content: 'Palet proyek A adalah cyan', source: 'brief',
    trust: 'USER_CONFIRMED', approvedByUser: true,
  });
  assert.ok(inA, 'an approved project memory must be stored');
  const inB = await MemoryContextManager.addProjectMemory({
    projectId: PROJECT_B, content: 'Palet proyek B adalah merah', source: 'brief',
    trust: 'USER_CONFIRMED', approvedByUser: true,
  });
  assert.ok(inB);
  assert.equal(MemoryContextManager.getProjectMemory(PROJECT_A).length, 1);
  assert.equal(MemoryContextManager.getProjectMemory(PROJECT_B).length, 1);
  assert.ok(!MemoryContextManager.getProjectMemory(PROJECT_B).some(i => i.content.includes('proyek A')),
    'project B must not see project A memory');

  // --- an unapproved write is refused outright ---
  const unapproved = await MemoryContextManager.addProjectMemory({
    projectId: PROJECT_A, content: 'Tidak disetujui', source: 'web-page',
    trust: 'UNVERIFIED', approvedByUser: false,
  });
  assert.equal(unapproved, null, 'project memory must require the user approval flag');
  assert.equal(MemoryContextManager.getProjectMemory(PROJECT_A).length, 1);

  // --- deletion survives re-initialization: a corrected preference must not come back ---
  assert.equal(await MemoryContextManager.deleteProjectMemory(PROJECT_A, inA.id), true);
  assert.equal(MemoryContextManager.getProjectMemory(PROJECT_A).length, 0);
  MemoryContextManager.setStorageProvider(store);
  await MemoryContextManager.initializeProject(PROJECT_A);
  await MemoryContextManager.initializeProject(PROJECT_B);
  assert.equal(MemoryContextManager.getProjectMemory(PROJECT_A).length, 0,
    'a deleted project memory must not reappear after reload');
  assert.equal(MemoryContextManager.getProjectMemory(PROJECT_B).length, 1,
    'the other project must be untouched by that deletion');

  // --- a persisted record carrying a foreign projectId is rejected on load ---
  await store.set('memory', `project-context:${PROJECT_A}`, {
    projectId: PROJECT_A,
    items: [
      { id: 'foreign', layer: 'PROJECT', projectId: PROJECT_B, content: 'Bocor dari B',
        source: 'tamper', trust: 'USER_CONFIRMED', approvedByUser: true,
        createdAt: Date.now(), updatedAt: Date.now() },
      { id: 'ownitem', layer: 'PROJECT', projectId: PROJECT_A, content: 'Milik A',
        source: 'brief', trust: 'USER_CONFIRMED', approvedByUser: true,
        createdAt: Date.now(), updatedAt: Date.now() },
    ],
  });
  await MemoryContextManager.initializeProject(PROJECT_A);
  const loadedA = MemoryContextManager.getProjectMemory(PROJECT_A);
  assert.equal(loadedA.length, 1, 'only the project own items may load');
  assert.equal(loadedA[0].id, 'ownitem');

  // --- runtime layers are per session/task and are dropped on reset ---
  MemoryContextManager.addWorking('task-1', 'konteks sementara');
  MemoryContextManager.addConversation('session-1', PROJECT_A, 'user', 'halo');
  assert.equal(MemoryContextManager.getWorking('task-1').length, 1);
  assert.equal(MemoryContextManager.getWorking('task-2').length, 0, 'working memory is per task');
  assert.equal(MemoryContextManager.getConversation('session-2').length, 0, 'conversation is per session');
  MemoryContextManager.resetRuntimeLayers();
  assert.equal(MemoryContextManager.getWorking('task-1').length, 0, 'a restart drops working memory');
  assert.equal(MemoryContextManager.getConversation('session-1').length, 0, 'a restart drops conversation');
  assert.equal(MemoryContextManager.getProjectMemory(PROJECT_A).length, 1,
    'resetting runtime layers must not touch project memory');

  // --- working memory expires on its own TTL ---
  MemoryContextManager.addWorking('task-ttl', 'kedaluwarsa', 'runtime', 1);
  MemoryContextManager.purgeExpired(Date.now() + 1000);
  assert.equal(MemoryContextManager.getWorking('task-ttl').length, 0, 'expired working memory must purge');

  // --- long-term memory is a separate layer that needs approval ---
  const untrusted = MioMemoryManager.proposeMemory({
    content: 'Dari halaman web', source: 'web-page', confidence: 0.5,
    permissionLevel: 'L1_SUGGEST', category: 'PREFERENCE',
  } as Parameters<typeof MioMemoryManager.proposeMemory>[0]);
  assert.notEqual(untrusted.status, 'SAVED', 'an untrusted source must not save straight to memory');
  if (untrusted.status === 'PENDING_USER_APPROVAL' && untrusted.candidate) {
    assert.equal(MioMemoryManager.rejectCandidate(untrusted.candidate.id), true);
    assert.equal(MioMemoryManager.getMemories().some(m => m.content === 'Dari halaman web'), false,
      'a rejected candidate must never become a memory');
  }

  // --- a long-term memory the user deletes does not come back on reload ---
  const kept = MioMemoryManager.addMemory({
    content: 'Pengguna memilih bahasa Indonesia', source: 'user-explicit', confidence: 1,
    permissionLevel: 'L1_SUGGEST', category: 'PREFERENCE',
  } as Parameters<typeof MioMemoryManager.addMemory>[0]);
  assert.ok(kept, 'an explicit user memory must be saved');
  await MioMemoryManager.flush();
  assert.equal(MioMemoryManager.deleteMemory(kept.id), true);
  await MioMemoryManager.flush();
  await MioMemoryManager.initialize();
  assert.equal(MioMemoryManager.getMemories().some(m => m.id === kept.id), false,
    'a deleted long-term memory must not reappear after reload');

  // --- the record disappears while the app runs: a reload must not keep the stale copy ---
  // This reaches the no-record branch of initialize() without switching stores, which is the
  // only way to exercise it: a provider switch already empties the in-memory copy first.
  const vanishing = MioMemoryManager.addMemory({
    content: 'Akan hilang dari store', source: 'user-explicit', confidence: 1,
    permissionLevel: 'L1_SUGGEST', category: 'PREFERENCE',
  } as Parameters<typeof MioMemoryManager.addMemory>[0]);
  assert.ok(vanishing);
  await MioMemoryManager.flush();
  await store.delete('memory', 'long-term-memory');
  await MioMemoryManager.initialize();
  assert.equal(MioMemoryManager.getMemories().length, 0,
    'a reload with no record must not keep the stale in-memory copy');

  // --- a store with no record loads as empty, not as whatever was already in memory ---
  const other = MioMemoryManager.addMemory({
    content: 'Tersimpan di store lama', source: 'user-explicit', confidence: 1,
    permissionLevel: 'L1_SUGGEST', category: 'PREFERENCE',
  } as Parameters<typeof MioMemoryManager.addMemory>[0]);
  assert.ok(other);
  await MioMemoryManager.flush();
  const freshStore = new InMemoryStorageProvider();
  MioMemoryManager.setStorageProvider(freshStore);
  assert.equal(MioMemoryManager.getMemories().length, 0,
    'switching stores must not carry the previous store memory across');
  await MioMemoryManager.initialize();
  assert.equal(MioMemoryManager.getMemories().length, 0,
    'a store with no record must load as empty');
  // The old store must still hold its own data; clearing memory must not have erased it.
  const persisted = await store.get<{ memories: unknown[] }>('memory', 'long-term-memory');
  assert.ok(Array.isArray(persisted?.memories) && persisted.memories.length >= 1,
    'the previous store must keep its own persisted memory');

  console.log(JSON.stringify({
    stage: 'M-3.01/AC-02/AC-16',
    projectMemoryIsolated: true,
    unapprovedProjectWriteRefused: true,
    deletionSurvivesReload: true,
    otherProjectUntouchedByDeletion: true,
    foreignProjectItemRejectedOnLoad: true,
    runtimeLayersPerSessionAndTask: true,
    restartDropsRuntimeLayers: true,
    workingMemoryExpires: true,
    longTermNeedsApproval: true,
    rejectedCandidateNeverStored: true,
    deletedLongTermDoesNotReturn: true,
    vanishedRecordDropsStaleCopy: true,
    emptyStoreLoadsEmpty: true,
    previousStoreDataPreserved: true,
    // Deliberately false: scope of this suite.
    uiPathVerified: false,
    semanticRetrievalQualityVerified: false,
    realRestartVerified: false,
    encryptionAtRestVerified: false,
  }));
}

main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
