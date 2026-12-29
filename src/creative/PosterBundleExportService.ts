/**
 * The renderer edge of the poster export: the only part that touches the DOM.
 *
 * Everything that can be decided from data lives in PosterBundle.ts and is tested headlessly.
 * What is left here is rasterizing a canvas and handing the file to the browser, kept behind the
 * same L4 permission the previous export asked for. That governance is preserved deliberately:
 * the redesign is about reporting the truth, not about loosening a control.
 */
import { eventBus } from '../core/EventBus';
import { PermissionEngine } from '../security/PermissionEngine';
import type { MioSystemMode } from '../types/core';
import type { CreativeDocument } from '../types/creativeDocument';
import {
  exportPosterBundle, serializePosterBundle,
  type PosterBundle, type PosterRasterizer,
} from './PosterBundle';

/**
 * canvas.toBlob is a callback API. The previous export called it and returned `true` on the next
 * line, before the callback had run, so it reported success without knowing whether a blob
 * existed. Here the promise settles on the callback, and no blob means no render.
 */
export const createCanvasPosterRasterizer = (canvas: HTMLCanvasElement): PosterRasterizer => ({
  async rasterize() {
    if (!Number.isInteger(canvas.width) || !Number.isInteger(canvas.height) || canvas.width <= 0 || canvas.height <= 0) return null;
    const blob = await new Promise<Blob | null>((resolve) => { canvas.toBlob(resolve, 'image/png'); });
    if (!blob) return null;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (bytes.length === 0) return null;
    return { format: 'image/png', width: canvas.width, height: canvas.height, bytes };
  },
});

export type PosterBundleExportOutcome =
  | { ok: true; bundle: PosterBundle; renderIncluded: boolean; warnings: string[]; filename: string }
  | { ok: false; error: string };

/**
 * Hands the bundle to the browser. A download cannot be confirmed from script: the browser may
 * still cancel it or the user may dismiss it. This returns nothing and the caller must not
 * describe the result as a saved file, only as an export that was handed over.
 */
const handOverToBrowser = (text: string, filename: string): void => {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = 'noopener';
    anchor.click();
  } finally {
    URL.revokeObjectURL(url);
  }
};

export async function exportPosterBundleFromCanvas(
  creativeDocument: CreativeDocument,
  canvas: HTMLCanvasElement | null,
  filename = 'MIO_Poster.mioposter.json',
  mode: MioSystemMode = 'GRAPHIC',
): Promise<PosterBundleExportOutcome> {
  const authorized = await PermissionEngine.requestPermission({
    action: 'EXPORT_POSTER_BUNDLE',
    target: filename,
    level: 'L4_EXECUTE',
    changes: ['Write the poster document and its layer stack into a re-openable bundle', 'Hand the bundle to the browser for download'],
    risks: [],
    expectedResult: `Export a layered poster bundle for ${creativeDocument.id}`,
  });
  if (!authorized) return { ok: false, error: 'EXPORT_POSTER_BUNDLE_DENIED' };

  // A missing canvas is not a reason to lose the poster: the bundle is still lossless without a
  // flat render, and the warning says the appearance is absent rather than implying it is there.
  const rasterizer = canvas ? createCanvasPosterRasterizer(canvas) : undefined;
  const result = await exportPosterBundle(creativeDocument, { rasterizer });
  if (!result.ok) {
    eventBus.emit('ACTIVITY_LOG', { timestamp: Date.now(), message: `Poster export refused: ${result.error}`, mode });
    return { ok: false, error: result.error };
  }

  handOverToBrowser(serializePosterBundle(result.bundle), filename);
  const appearance = result.renderIncluded ? 'with appearance' : 'without appearance';
  const trailer = result.warnings.length ? ` (${result.warnings.join('; ')})` : '';
  eventBus.emit('ACTIVITY_LOG', {
    timestamp: Date.now(),
    message: `Poster bundle ${filename} handed to the browser ${appearance}, ${result.bundle.layers.length} layer(s)${trailer}`,
    mode,
  });
  return { ok: true, bundle: result.bundle, renderIncluded: result.renderIncluded, warnings: result.warnings, filename };
}
