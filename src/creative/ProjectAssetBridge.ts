/**
 * Bridges a creative document's `source: 'project'` asset to the project store.
 *
 * `asset.register` can record a `projectAssetId`, but nothing resolved it, so the reference was a
 * promise no code kept: a layer could name a project asset that had never existed, or that the
 * project no longer held, and neither case was detectable. This module stores a payload, resolves a
 * reference back to it, and audits a document for references that have gone stale.
 *
 * The store is injected rather than reached through the ProjectManager singleton, so every rule
 * below is verifiable headlessly.
 */
import type { AssetOrigin, AssetType, ProjectAsset } from '../types/project';
import type { CreativeAssetReference, CreativeDocument } from '../types/creativeDocument';
import { CreativeDocumentKernel, creativeAssetErrors } from './CreativeDocumentKernel';
import { ProjectManager } from '../project/ProjectManager';

/** Marks a project asset as holding creative pixels, so a project asset that holds something else
 * — a document source, a generated JSON blob — is never mistaken for a layer's bitmap. */
export const CREATIVE_ASSET_PAYLOAD_KIND = 'MIO_CREATIVE_ASSET_PAYLOAD_V1';

/**
 * The project store is a separate serialization unit, so a payload here no longer rides on every
 * creative-document autosave. It does ride on every project flush, which is why there is still a
 * bound; moving the weight is not the same as removing it.
 */
export const MAX_PROJECT_ASSET_PAYLOAD_CHARS = 64 * 1024 * 1024;

export interface CreativeAssetPayload {
  kind: typeof CREATIVE_ASSET_PAYLOAD_KIND;
  mediaType: string;
  bytesBase64: string;
  width?: number;
  height?: number;
}

export type ProjectAssetRecord = Pick<ProjectAsset, 'id' | 'name' | 'data'>;

/** The narrow slice of the project store this bridge needs. */
export interface ProjectAssetStore {
  add(input: Omit<ProjectAsset, 'id' | 'createdAt' | 'updatedAt' | 'version'>): ProjectAssetRecord;
  get(projectAssetId: string): ProjectAssetRecord | undefined;
}

export const projectManagerAssetStore: ProjectAssetStore = {
  add: (input) => ProjectManager.addAsset(input),
  get: (projectAssetId) => ProjectManager.getProject().assets.find((asset) => asset.id === projectAssetId),
};

export interface ProjectBackedAssetRequest {
  name: string;
  mediaType: string;
  bytesBase64: string;
  assetType: AssetType;
  width?: number;
  height?: number;
  origin?: AssetOrigin;
}

export type ProjectBackedAssetResult =
  | { ok: true; reference: CreativeAssetReference; projectAssetId: string }
  /** `orphanedProjectAssetId` is set when the payload reached the store but the document refused the
   * reference. ProjectManager has no removal API, so this bridge cannot take it back; it is named
   * here so a caller can report it rather than leave it silently behind. */
  | { ok: false; error: string; orphanedProjectAssetId?: string };

/** Derived, so registering the same project asset twice collides and is refused by the kernel
 * rather than producing two creative references to one payload. */
export const creativeAssetIdForProjectAsset = (projectAssetId: string): string => `creative_asset_${projectAssetId}`;

export function registerProjectBackedAsset(
  kernel: CreativeDocumentKernel,
  request: ProjectBackedAssetRequest,
  store: ProjectAssetStore = projectManagerAssetStore,
): ProjectBackedAssetResult {
  if (typeof request.bytesBase64 !== 'string' || request.bytesBase64.length === 0) return { ok: false, error: 'PROJECT_ASSET_PAYLOAD_EMPTY' };
  if (request.bytesBase64.length > MAX_PROJECT_ASSET_PAYLOAD_CHARS) return { ok: false, error: 'PROJECT_ASSET_PAYLOAD_TOO_LARGE' };

  // Check everything that can be checked BEFORE the payload reaches the store, so the window in
  // which a stored payload can be orphaned by a refusal is as small as this design allows.
  const draft: CreativeAssetReference = {
    id: creativeAssetIdForProjectAsset('pending'), name: request.name, mediaType: request.mediaType,
    source: 'project', projectAssetId: 'pending',
  };
  const draftErrors = creativeAssetErrors(draft.id, draft);
  if (draftErrors.length) return { ok: false, error: `PROJECT_ASSET_REFERENCE_INVALID: ${draftErrors.join(' ')}` };

  const payload: CreativeAssetPayload = {
    kind: CREATIVE_ASSET_PAYLOAD_KIND, mediaType: request.mediaType, bytesBase64: request.bytesBase64,
    ...(request.width === undefined ? {} : { width: request.width }),
    ...(request.height === undefined ? {} : { height: request.height }),
  };

  let stored: ProjectAssetRecord;
  try {
    stored = store.add({
      name: request.name, type: request.assetType, origin: request.origin ?? 'USER-EDITED',
      filePath: `creative/${request.name}`, data: payload, verified: false,
      sizeBytes: request.bytesBase64.length,
    });
  } catch (error) {
    return { ok: false, error: `PROJECT_ASSET_STORE_REFUSED: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!stored?.id) return { ok: false, error: 'PROJECT_ASSET_STORE_RETURNED_NO_ID' };

  const reference: CreativeAssetReference = {
    id: creativeAssetIdForProjectAsset(stored.id), name: request.name, mediaType: request.mediaType,
    source: 'project', projectAssetId: stored.id,
  };
  try {
    kernel.execute({ actor: 'user', command: { type: 'asset.register', asset: reference } });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), orphanedProjectAssetId: stored.id };
  }
  return { ok: true, reference, projectAssetId: stored.id };
}

export type CreativeAssetResolution =
  | { ok: true; payload: CreativeAssetPayload }
  | { ok: false; error: string };

export function resolveCreativeAssetPayload(
  document: CreativeDocument,
  assetId: string,
  store: ProjectAssetStore = projectManagerAssetStore,
): CreativeAssetResolution {
  const asset = document.assets?.[assetId];
  if (!asset) return { ok: false, error: 'CREATIVE_ASSET_NOT_REGISTERED' };
  if (asset.source !== 'project') return { ok: false, error: 'CREATIVE_ASSET_NOT_PROJECT_BACKED' };
  if (!asset.projectAssetId) return { ok: false, error: 'CREATIVE_ASSET_MISSING_PROJECT_ID' };

  const record = store.get(asset.projectAssetId);
  // This is the stale reference the document could never detect on its own.
  if (!record) return { ok: false, error: 'PROJECT_ASSET_MISSING' };

  const payload = record.data as CreativeAssetPayload | undefined;
  // A project asset holding something else must not be read as pixels.
  if (!payload || typeof payload !== 'object' || payload.kind !== CREATIVE_ASSET_PAYLOAD_KIND) return { ok: false, error: 'PROJECT_ASSET_NOT_A_CREATIVE_PAYLOAD' };
  if (typeof payload.bytesBase64 !== 'string' || payload.bytesBase64.length === 0) return { ok: false, error: 'PROJECT_ASSET_PAYLOAD_EMPTY' };
  // The document and the store each record the media type; disagreement means one of them has been
  // edited behind the other's back, and guessing which is right would be worse than refusing.
  if (payload.mediaType !== asset.mediaType) return { ok: false, error: 'PROJECT_ASSET_MEDIA_TYPE_MISMATCH' };
  return { ok: true, payload };
}

export interface StaleAssetReference { assetId: string; projectAssetId: string; problem: string; referencedBy: string[] }

/**
 * Whether the project store can be trusted to answer what it holds.
 *
 * This distinction is load-bearing. ProjectManager starts with an empty runtime project and only
 * fills it when initialize() resolves, so auditing before that would report every project-backed
 * reference as missing and tell the user their pixels are gone when the project has merely not
 * loaded. Worse, initialize() sets initialized = true on its failure path too, keeping the empty
 * project: there the payload may well exist on disk and simply be unreachable, so "the project no
 * longer holds it" would be wrong where "this cannot be verified" is right.
 */
export type ProjectStoreReadiness = 'READY' | 'NOT_INITIALIZED' | 'UNAVAILABLE';

export type WorkspaceAssetAudit =
  | { checked: true; reason: null; stale: StaleAssetReference[] }
  | { checked: false; reason: Exclude<ProjectStoreReadiness, 'READY'>; stale: StaleAssetReference[] };

export interface AssetAuditNotice { tone: 'missing' | 'unverified'; headline: string; detail: string }

/**
 * What to put in front of the operator, or null for nothing.
 *
 * Two of the four cases are silent, and they are silent for different reasons:
 *
 * - A checked, clean audit has nothing to say.
 * - NOT_INITIALIZED is transient. The project is still loading and the hook re-audits when it
 *   arrives, so a banner here would appear and vanish within a moment of opening. Showing nothing
 *   does mean a clean workspace and a still-loading one look alike for that moment, which is the
 *   cost of not flashing a scary message at every open; UNAVAILABLE, which does not resolve on its
 *   own, is the case that must always be visible.
 *
 * Returning a description rather than JSX keeps every rule above verifiable without a renderer.
 */
export function describeAssetAudit(audit: WorkspaceAssetAudit | undefined): AssetAuditNotice | null {
  if (!audit) return null;
  if (!audit.checked) {
    if (audit.reason !== 'UNAVAILABLE') return null;
    return {
      tone: 'unverified',
      headline: 'Layer sources could not be verified',
      // Says what is unknown, and explicitly does not claim a loss.
      detail: 'The project store is unavailable, so Mio cannot tell whether this document\'s layer sources are still present. Nothing is reported as lost.',
    };
  }
  if (audit.stale.length === 0) return null;
  const names = audit.stale.map((entry) => entry.referencedBy.length ? `${entry.assetId} (used by ${entry.referencedBy.join(', ')})` : `${entry.assetId} (unused)`);
  return {
    tone: 'missing',
    headline: `${audit.stale.length} layer source${audit.stale.length === 1 ? '' : 's'} missing from the project`,
    detail: names.join('; '),
  };
}

/**
 * Audits a workspace on open, and declines to conclude anything while the store cannot answer.
 * An empty `stale` with `checked: false` means "not examined", never "nothing wrong": a caller that
 * reads only `stale.length` would turn an unavailable store into a clean bill of health.
 */
export function auditWorkspaceAssets(
  document: CreativeDocument,
  readiness: ProjectStoreReadiness,
  store: ProjectAssetStore = projectManagerAssetStore,
): WorkspaceAssetAudit {
  if (readiness !== 'READY') return { checked: false, reason: readiness, stale: [] };
  return { checked: true, reason: null, stale: auditProjectAssetReferences(document, store) };
}

/**
 * Lists the project-backed references this document cannot resolve. A document can be perfectly
 * valid and still hold these: validation checks that a node's asset exists in the document, never
 * that the project still holds the payload behind it.
 */
export function auditProjectAssetReferences(
  document: CreativeDocument,
  store: ProjectAssetStore = projectManagerAssetStore,
): StaleAssetReference[] {
  const stale: StaleAssetReference[] = [];
  for (const [assetId, asset] of Object.entries(document.assets ?? {})) {
    if (asset.source !== 'project') continue;
    const resolution = resolveCreativeAssetPayload(document, assetId, store);
    if (resolution.ok) continue;
    stale.push({
      assetId, projectAssetId: asset.projectAssetId ?? '', problem: resolution.error,
      referencedBy: Object.values(document.nodes).filter((node) => (node.assetReferenceIds ?? []).includes(assetId)).map((node) => node.id),
    });
  }
  return stale;
}
