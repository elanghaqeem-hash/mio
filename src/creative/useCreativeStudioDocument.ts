import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { eventBus } from '../core/EventBus';
import { ProjectManager } from '../project/ProjectManager';
import { defaultStorageProvider } from '../storage/StorageRuntime';
import type { MioSystemMode } from '../types/core';
import type { CreativeCommand, CreativeDocument } from '../types/creativeDocument';
import { creativeAssetHandoff, type CreativeAssetHandoff } from './CreativeAssetHandoff';
import { createCreativeWorkspaceId, migrateLegacyCreativeDocument } from './CreativeDocumentFactory';
import { CreativeDocumentKernel } from './CreativeDocumentKernel';
import { CreativeAutosaveController, CreativeDocumentRepository } from './CreativeDocumentRepository';
import { auditWorkspaceAssets, registerProjectBackedAsset, type ProjectBackedAssetRequest, type ProjectBackedAssetResult, type ProjectStoreReadiness, type WorkspaceAssetAudit } from './ProjectAssetBridge';

export type CreativeWorkspaceStatus = 'LOADING' | 'READY' | 'DIRTY' | 'SAVED' | 'RECOVERED' | 'ERROR';
export interface CreativeStudioWorkspace<T> { document: CreativeDocument; state: T; setState: Dispatch<SetStateAction<T>>; status: CreativeWorkspaceStatus; error: string | null; canUndo: boolean; canRedo: boolean; undo: () => void; redo: () => void; save: () => Promise<void>; assetAudit: WorkspaceAssetAudit; registerAsset: (request: ProjectBackedAssetRequest) => ProjectBackedAssetResult; }
class CreativeStudioRuntime<T> { public readonly workspaceId: string; public readonly repository: CreativeDocumentRepository; public readonly autosave: CreativeAutosaveController; private kernelValue: CreativeDocumentKernel; private stateValue: T; public constructor(fileName: string, initialState: T) { this.workspaceId = createCreativeWorkspaceId(fileName); const initialDocument = migrateLegacyCreativeDocument(fileName, initialState, 0, this.workspaceId); this.repository = new CreativeDocumentRepository(defaultStorageProvider); this.autosave = new CreativeAutosaveController(this.repository); this.kernelValue = new CreativeDocumentKernel(initialDocument); this.stateValue = structuredClone(initialState); } public get kernel(): CreativeDocumentKernel { return this.kernelValue; } public get state(): T { return this.stateValue; } public replaceKernel(document: CreativeDocument): void { this.kernelValue = new CreativeDocumentKernel(document); } public replaceState(state: T): void { this.stateValue = state; } }
const readLegacyState = <T>(document: CreativeDocument, fallback: T): T => { const value = document.metadata.legacyData; return value && typeof value === 'object' ? structuredClone(value) as T : fallback; };
const modeForFile = (fileName: string): MioSystemMode | null => { const lower = fileName.toLowerCase(); if (lower.endsWith('.mio3d')) return '3D'; if (lower.endsWith('.mioanim')) return 'ANIMATION'; if (lower.endsWith('.miomotion')) return 'MOTION_2D'; if (lower.endsWith('.mioart')) return 'GRAPHIC'; if (lower.endsWith('.miodraw')) return 'DRAWING'; if (lower.endsWith('.miophoto')) return 'PHOTO'; if (lower.endsWith('.miosfx')) return 'SFX'; if (lower.endsWith('.miomusic')) return 'MUSIC'; return null; };
export const createStudioStateCommand = <T>(document: CreativeDocument, fileName: string, state: T): CreativeCommand => { const projected = migrateLegacyCreativeDocument(fileName, state, document.updatedAt, document.id); const recordedManagedIds = Array.isArray(document.metadata.legacyManagedNodeIds) ? document.metadata.legacyManagedNodeIds.filter((nodeId): nodeId is string => typeof nodeId === 'string') : document.rootNodeIds; const deletes: CreativeCommand[] = recordedManagedIds.filter((nodeId) => Boolean(document.nodes[nodeId])).map((nodeId) => ({ type: 'node.delete', nodeId })); const creates: CreativeCommand[] = projected.rootNodeIds.map((nodeId) => ({ type: 'node.create', node: projected.nodes[nodeId] })); const selectedNodeId = projected.rootNodeIds[0] ?? null; return { type: 'batch', commands: [...deletes, ...creates, { type: 'document.update', changes: { metadata: { ...document.metadata, legacyManagedNodeIds: [...projected.rootNodeIds], legacyData: structuredClone(state) }, ...(projected.timeline ? { timeline: projected.timeline } : {}) } }, { type: 'selection.set', nodeIds: selectedNodeId ? [selectedNodeId] : [], primaryNodeId: selectedNodeId }] }; };
export const useCreativeStudioDocument = <T,>(fileName: string, initialState: T): CreativeStudioWorkspace<T> => {
  const [runtime] = useState(() => new CreativeStudioRuntime(fileName, initialState)); const [document, setDocument] = useState(() => runtime.kernel.snapshot()); const [state, setReactState] = useState<T>(() => runtime.state); const [status, setStatus] = useState<CreativeWorkspaceStatus>('LOADING'); const [error, setError] = useState<string | null>(null); const studioMode = modeForFile(fileName); const linkedAssetIdRef = useRef<string | null>(null); const applyingHandoffRef = useRef(false);
  const [assetAudit, setAssetAudit] = useState<WorkspaceAssetAudit>({ checked: false, reason: 'NOT_INITIALIZED', stale: [] });
  // Set when project storage failed: ProjectManager then keeps its empty runtime project and still
  // reports itself initialized, so without this the audit would call every payload missing when it
  // is only unreachable.
  const projectStoreUnavailableRef = useRef(false);
  const syncSnapshot = useCallback((snapshot: CreativeDocument, fallback: T, nextStatus: CreativeWorkspaceStatus) => { const legacyState = readLegacyState(snapshot, fallback); runtime.replaceState(legacyState); setReactState(legacyState); setDocument(snapshot); setStatus(nextStatus); setError(null); }, [runtime]);
  useEffect(() => { let active = true; const open = async (): Promise<void> => { try { const durable = await runtime.repository.load(runtime.workspaceId); const recovery = await runtime.repository.loadRecovery(runtime.workspaceId); const recovered = recovery && (!durable || recovery.savedAt > durable.updatedAt) ? recovery.document : null; const opened = recovered ?? durable ?? migrateLegacyCreativeDocument(fileName, initialState, Date.now(), runtime.workspaceId); if (!durable && !recovered) await runtime.repository.save(opened); if (!active) return; runtime.replaceKernel(opened); syncSnapshot(runtime.kernel.snapshot(), initialState, recovered ? 'RECOVERED' : 'READY'); } catch (reason) { if (!active) return; setStatus('ERROR'); setError(reason instanceof Error ? reason.message : String(reason)); } }; void open(); return () => { active = false; runtime.autosave.cancel(); }; }, [fileName, initialState, runtime, syncSnapshot]);
  /**
   * Tells the user when a layer's pixels are no longer in the project. The capability existed and
   * was tested, but nothing called it, so a poster could open with its raster layers silently
   * unbacked. The audit never blocks opening: the document is still valid and the operator should
   * see their work with the loss reported, not be shut out of it.
   */
  useEffect(() => {
    if (status === 'LOADING' || status === 'ERROR') return;
    const readiness = (): ProjectStoreReadiness => projectStoreUnavailableRef.current ? 'UNAVAILABLE' : ProjectManager.isInitialized() ? 'READY' : 'NOT_INITIALIZED';
    const run = (): void => {
      const audit = auditWorkspaceAssets(document, readiness());
      setAssetAudit(audit);
      // Only report a loss that was actually established. An unchecked audit has an empty list too,
      // and announcing "no problems" from it would be the same untruth in the opposite direction.
      if (audit.checked && audit.stale.length > 0) eventBus.emit('ACTIVITY_LOG', { timestamp: Date.now(), message: `${audit.stale.length} layer source(s) missing from the project: ${audit.stale.map((entry) => entry.assetId).join(', ')}`, mode: studioMode ?? 'PROJECT' });
    };
    run();
    const onStorageError = (payload: { scope?: string }): void => { if (payload?.scope === 'PROJECT') { projectStoreUnavailableRef.current = true; run(); } };
    // Re-run when the project finishes loading or its assets change: initialize() emits this, so a
    // workspace opened first stops reporting NOT_INITIALIZED once the project is actually there.
    const offUpdated = eventBus.on('PROJECT_UPDATED', run);
    const offError = eventBus.on<{ scope?: string }>('STORAGE_ERROR', onStorageError);
    return () => { offUpdated(); offError(); };
  }, [document, status, studioMode]);

  const setState: Dispatch<SetStateAction<T>> = useCallback((update) => { try { const next = typeof update === 'function' ? (update as (previous: T) => T)(runtime.state) : update; const current = runtime.kernel.snapshot(); const snapshot = runtime.kernel.execute({ actor: 'user', command: createStudioStateCommand(current, fileName, next) }); syncSnapshot(snapshot, next, 'DIRTY'); runtime.autosave.schedule(snapshot); if (linkedAssetIdRef.current && !applyingHandoffRef.current) ProjectManager.updateAssetData(linkedAssetIdRef.current, structuredClone(next), 'USER-EDITED'); } catch (reason) { setStatus('ERROR'); setError(reason instanceof Error ? reason.message : String(reason)); } }, [fileName, runtime, syncSnapshot]);
  useEffect(() => { if (!studioMode || status === 'LOADING' || status === 'ERROR') return; const applyHandoff = (handoff: CreativeAssetHandoff) => { if (handoff.mode !== studioMode) return; const asset = ProjectManager.getProject().assets.find((candidate) => candidate.id === handoff.assetId); if (!asset || !asset.data || typeof asset.data !== 'object') return; applyingHandoffRef.current = true; linkedAssetIdRef.current = asset.id; try { setState(structuredClone(asset.data) as T); ProjectManager.markAssetOpened(asset.id, handoff.taskId); creativeAssetHandoff.consume(studioMode); eventBus.emit('ACTIVITY_LOG', { timestamp: Date.now(), message: `Loaded generated asset ${asset.name} into ${studioMode} studio`, mode: studioMode }); } finally { applyingHandoffRef.current = false; } }; const pending = creativeAssetHandoff.peek(); if (pending?.mode === studioMode) applyHandoff(pending); return eventBus.on<CreativeAssetHandoff>('CREATIVE_ASSET_READY', applyHandoff); }, [setState, status, studioMode]);
  /**
   * Registers a layer source without handing the kernel out. A view needs to put pixels in the
   * document, not to execute arbitrary commands against it, so this is the whole of that authority.
   * The caller must register the asset before adding the layer that references it: a layer carrying
   * assetId projects into assetReferenceIds, and the kernel rejects a reference to an asset the
   * document does not yet hold.
   */
  const registerAsset = useCallback((request: ProjectBackedAssetRequest): ProjectBackedAssetResult => {
    const result = registerProjectBackedAsset(runtime.kernel, request);
    if (result.ok) {
      const snapshot = runtime.kernel.snapshot();
      syncSnapshot(snapshot, runtime.state, 'DIRTY');
      runtime.autosave.schedule(snapshot);
    }
    return result;
  }, [runtime, syncSnapshot]);

  const undo = useCallback(() => { const snapshot = runtime.kernel.undo('user'); syncSnapshot(snapshot, runtime.state, 'DIRTY'); runtime.autosave.schedule(snapshot); if (linkedAssetIdRef.current) ProjectManager.updateAssetData(linkedAssetIdRef.current, structuredClone(runtime.state), 'USER-EDITED'); }, [runtime, syncSnapshot]);
  const redo = useCallback(() => { const snapshot = runtime.kernel.redo('user'); syncSnapshot(snapshot, runtime.state, 'DIRTY'); runtime.autosave.schedule(snapshot); if (linkedAssetIdRef.current) ProjectManager.updateAssetData(linkedAssetIdRef.current, structuredClone(runtime.state), 'USER-EDITED'); }, [runtime, syncSnapshot]);
  const save = useCallback(async () => { try { await runtime.autosave.flush(runtime.kernel.snapshot()); if (linkedAssetIdRef.current) { ProjectManager.updateAssetData(linkedAssetIdRef.current, structuredClone(runtime.state), 'USER-EDITED'); await ProjectManager.flush(); } setStatus('SAVED'); setError(null); } catch (reason) { setStatus('ERROR'); setError(reason instanceof Error ? reason.message : String(reason)); } }, [runtime]);
  return { document, state, setState, status, error, canUndo: runtime.kernel.canUndo(), canRedo: runtime.kernel.canRedo(), undo, redo, save, assetAudit, registerAsset };
};