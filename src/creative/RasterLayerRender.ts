/**
 * Deciding what a raster layer should draw.
 *
 * Importing an image gave a layer an asset, but the canvas had no branch for `type: 'raster'`, so
 * the picture never appeared. The decision of what each raster layer has to draw — a real image, or
 * a marker saying its pixels are not there — is made here, as data, so it is verifiable without a
 * canvas. Only the drawing itself happens in the view.
 */
import type { CreativeDocument } from '../types/creativeDocument';
import { RASTER_LAYER_MEDIA_TYPES } from './ImageAssetImport';
import { resolveCreativeAssetPayload, projectManagerAssetStore, type CreativeAssetPayload, type ProjectAssetStore } from './ProjectAssetBridge';

export type RasterLayerSource =
  | { layerId: string; assetId: string; state: 'ready'; dataUrl: string; mediaType: string }
  /** The layer cannot show its pixels, and `reason` says why. This is never silently an empty area:
   * a transparent image and a lost source look identical on a canvas, and the operator has to be
   * able to tell them apart. */
  | { layerId: string; assetId: string | null; state: 'unresolved'; reason: string };

/**
 * Builds the `src` for a resolved payload.
 *
 * The media type is checked against the import allowlist rather than trusted from the document.
 * Import only ever records a sniffed raster type, but a document is a file a person can edit, and
 * this string becomes an image source — a hand-written `data:text/html;base64,...` has no business
 * being handed to a loader, whatever a browser would then do with it.
 */
export function dataUrlForPayload(payload: Pick<CreativeAssetPayload, 'mediaType' | 'bytesBase64'>): string | null {
  if (!RASTER_LAYER_MEDIA_TYPES.includes(payload.mediaType)) return null;
  if (typeof payload.bytesBase64 !== 'string' || payload.bytesBase64.length === 0) return null;
  // Anything outside the base64 alphabet cannot have come from encodeBase64, and would make the
  // URL mean something other than its declared payload.
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(payload.bytesBase64)) return null;
  return `data:${payload.mediaType};base64,${payload.bytesBase64}`;
}

export interface RasterLayerInput { id: string; type: string; assetId?: string }

/**
 * Resolution only. Visibility and ordering stay with the renderer, which already skips a hidden
 * layer before it would reach any of this.
 */
export function planRasterLayerSources(
  document: CreativeDocument,
  layers: readonly RasterLayerInput[],
  store: ProjectAssetStore = projectManagerAssetStore,
): RasterLayerSource[] {
  const plan: RasterLayerSource[] = [];
  for (const layer of layers) {
    if (layer.type !== 'raster') continue;
    if (!layer.assetId) { plan.push({ layerId: layer.id, assetId: null, reason: 'RASTER_LAYER_HAS_NO_ASSET', state: 'unresolved' }); continue; }
    const resolution = resolveCreativeAssetPayload(document, layer.assetId, store);
    if (!resolution.ok) { plan.push({ layerId: layer.id, assetId: layer.assetId, reason: resolution.error, state: 'unresolved' }); continue; }
    const dataUrl = dataUrlForPayload(resolution.payload);
    if (!dataUrl) { plan.push({ layerId: layer.id, assetId: layer.assetId, reason: 'RASTER_LAYER_SOURCE_UNUSABLE', state: 'unresolved' }); continue; }
    plan.push({ layerId: layer.id, assetId: layer.assetId, state: 'ready', dataUrl, mediaType: resolution.payload.mediaType });
  }
  return plan;
}
