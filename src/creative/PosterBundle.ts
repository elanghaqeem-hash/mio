/**
 * A poster export that can be reopened.
 *
 * AC-06 asks to export a poster, reopen it and check the appearance. A flat PNG cannot answer
 * that: it discards the layers, so reopening returns an image rather than the poster. This bundle
 * carries both — the document itself, losslessly, and an optional flat render for appearance.
 *
 * Three things the previous path got wrong and this one must not:
 *   - It answered `true` before `canvas.toBlob`'s callback ran, so it reported success without
 *     knowing anything had been produced. Here the result states what was produced, and a
 *     rasterizer that yields nothing is a failure to render, never a render.
 *   - It was DOM-bound, so nothing could test it. Rasterizing is injected here, which leaves the
 *     whole data path verifiable without a renderer.
 *   - Its output could not be reopened. `openPosterBundle` reconstructs the exact document.
 *
 * The digest detects corruption and casual tampering. It is NOT a signature: anyone holding the
 * bundle can recompute it. Do not read it as proof of origin.
 */
import { validateCreativeDocument } from './CreativeDocumentKernel';
import type { CreativeDocument, CreativeDocumentKind } from '../types/creativeDocument';

export const POSTER_BUNDLE_KIND = 'MIO_POSTER_BUNDLE_V1' as const;
export const POSTER_BUNDLE_SCHEMA_VERSION = 1;
const EXPORTABLE_KINDS: readonly CreativeDocumentKind[] = ['graphic', 'drawing'];
const MAX_RENDER_BYTES = 64 * 1024 * 1024;

export interface PosterBundleLayer {
  id: string;
  type: string;
  name: string;
  parentId: string | null;
  order: number;
  visible: boolean;
  locked: boolean;
}

export interface PosterBundleRender {
  format: 'image/png' | 'image/svg+xml';
  width: number;
  height: number;
  byteLength: number;
  bytesBase64: string;
  digest: string;
}

export interface PosterBundle {
  kind: typeof POSTER_BUNDLE_KIND;
  schemaVersion: number;
  exportedAt: number;
  documentId: string;
  documentKind: CreativeDocumentKind;
  revision: number;
  /** The poster itself. This is what makes the bundle re-openable. */
  document: CreativeDocument;
  /** A reader that does not know the kernel can still see the layer stack from this. */
  layers: PosterBundleLayer[];
  render?: PosterBundleRender;
  /** Over the document and layers only, so two exports of the same poster agree. */
  digest: string;
}

export interface PosterRasterOutput {
  format: 'image/png' | 'image/svg+xml';
  width: number;
  height: number;
  bytes: Uint8Array;
}

export interface PosterRasterizer {
  rasterize(document: CreativeDocument): Promise<PosterRasterOutput | null>;
}

export type PosterExportResult =
  | { ok: true; bundle: PosterBundle; renderIncluded: boolean; warnings: string[] }
  | { ok: false; error: string };

export type PosterOpenResult =
  | { ok: true; document: CreativeDocument; bundle: PosterBundle; renderIncluded: boolean }
  | { ok: false; error: string };

/** Key order must not change the digest: the document round-trips through JSON on the way back. */
const canonical = (value: unknown): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, candidate]) => candidate !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, candidate]) => `${JSON.stringify(key)}:${canonical(candidate)}`).join(',')}}`;
};

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Written out rather than taken from the environment, so Node and the renderer cannot differ. */
export const encodeBase64 = (bytes: Uint8Array): string => {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
    out += ALPHABET[a >> 2];
    out += ALPHABET[((a & 3) << 4) | ((b ?? 0) >> 4)];
    out += b === undefined ? '=' : ALPHABET[((b & 15) << 2) | ((c ?? 0) >> 6)];
    out += c === undefined ? '=' : ALPHABET[c & 63];
  }
  return out;
};

export const decodeBase64 = (text: string): Uint8Array => {
  const clean = text.replace(/=+$/, '');
  for (const character of clean) if (ALPHABET.indexOf(character) === -1) throw new Error('POSTER_BUNDLE_BASE64_INVALID');
  const bytes = new Uint8Array(Math.floor((clean.length * 6) / 8));
  let accumulator = 0, bits = 0, index = 0;
  for (const character of clean) {
    accumulator = (accumulator << 6) | ALPHABET.indexOf(character);
    bits += 6;
    if (bits >= 8) { bits -= 8; bytes[index++] = (accumulator >> bits) & 0xff; }
  }
  return bytes;
};

const sha256Hex = async (bytes: Uint8Array): Promise<string> => {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('POSTER_BUNDLE_DIGEST_UNAVAILABLE');
  const digest = await subtle.digest('SHA-256', bytes as unknown as ArrayBuffer);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
};

const digestText = (text: string): Promise<string> => sha256Hex(new TextEncoder().encode(text));

/** Depth-first from the roots, so `order` reflects the stack a reader would draw. */
export const posterLayersFromDocument = (document: CreativeDocument): PosterBundleLayer[] => {
  const layers: PosterBundleLayer[] = [];
  const visit = (id: string, parentId: string | null): void => {
    const node = document.nodes[id];
    if (!node) return;
    layers.push({ id: node.id, type: node.type, name: node.name, parentId,
      order: layers.length, visible: node.visible, locked: node.locked });
    for (const childId of node.childIds) visit(childId, node.id);
  };
  for (const rootId of document.rootNodeIds) visit(rootId, null);
  return layers;
};

/**
 * Exported so a reader can verify a bundle without opening it. It is deliberately NOT the only
 * check `openPosterBundle` makes: because the digest is not a signature, anyone can recompute it
 * after editing the bundle, so a forged layer list would carry a perfectly valid digest. That is
 * why the layer list is also re-derived from the document and compared.
 */
export const posterContentDigest = (document: CreativeDocument, layers: PosterBundleLayer[]): Promise<string> =>
  digestText(canonical({ document, layers }));

const contentDigest = posterContentDigest;

export async function exportPosterBundle(
  document: CreativeDocument,
  options: { rasterizer?: PosterRasterizer; now?: number } = {},
): Promise<PosterExportResult> {
  const validation = validateCreativeDocument(document);
  if (!validation.valid) return { ok: false, error: `POSTER_BUNDLE_DOCUMENT_INVALID: ${validation.errors.join(' ')}` };
  if (!EXPORTABLE_KINDS.includes(document.kind)) return { ok: false, error: `POSTER_BUNDLE_KIND_UNSUPPORTED: ${document.kind}` };

  const warnings: string[] = [];
  const layers = posterLayersFromDocument(document);
  let render: PosterBundleRender | undefined;

  if (options.rasterizer) {
    let output: PosterRasterOutput | null = null;
    try {
      output = await options.rasterizer.rasterize(document);
    } catch (error) {
      warnings.push(`render failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    // Nothing, empty bytes or a zero-sized frame is a failure to render. Reporting it as a render
    // is the exact mistake the previous export made by returning before its callback ran.
    if (output === null) {
      if (!warnings.length) warnings.push('render produced nothing');
    } else if (!(output.bytes instanceof Uint8Array) || output.bytes.length === 0) {
      warnings.push('render produced no bytes');
    } else if (!Number.isInteger(output.width) || !Number.isInteger(output.height) || output.width <= 0 || output.height <= 0) {
      warnings.push('render reported an empty frame');
    } else if (output.bytes.length > MAX_RENDER_BYTES) {
      warnings.push('render exceeded the bounded size');
    } else {
      render = { format: output.format, width: output.width, height: output.height,
        byteLength: output.bytes.length, bytesBase64: encodeBase64(output.bytes),
        digest: await sha256Hex(output.bytes) };
    }
  } else {
    warnings.push('no rasterizer supplied; the bundle carries no appearance');
  }

  const bundle: PosterBundle = {
    kind: POSTER_BUNDLE_KIND,
    schemaVersion: POSTER_BUNDLE_SCHEMA_VERSION,
    exportedAt: options.now ?? Date.now(),
    documentId: document.id,
    documentKind: document.kind,
    revision: document.revision,
    document,
    layers,
    ...(render ? { render } : {}),
    digest: await contentDigest(document, layers),
  };
  return { ok: true, bundle, renderIncluded: render !== undefined, warnings };
}

export const serializePosterBundle = (bundle: PosterBundle): string => JSON.stringify(bundle);

export async function openPosterBundle(raw: unknown): Promise<PosterOpenResult> {
  let candidate = raw;
  if (typeof candidate === 'string') {
    try { candidate = JSON.parse(candidate); } catch { return { ok: false, error: 'POSTER_BUNDLE_UNREADABLE' }; }
  }
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return { ok: false, error: 'POSTER_BUNDLE_UNREADABLE' };
  const bundle = candidate as Partial<PosterBundle>;
  if (bundle.kind !== POSTER_BUNDLE_KIND) return { ok: false, error: 'POSTER_BUNDLE_KIND_UNRECOGNIZED' };
  if (bundle.schemaVersion !== POSTER_BUNDLE_SCHEMA_VERSION) return { ok: false, error: `POSTER_BUNDLE_SCHEMA_UNSUPPORTED: ${String(bundle.schemaVersion)}` };
  if (!bundle.document || typeof bundle.document !== 'object' || !Array.isArray(bundle.layers)) return { ok: false, error: 'POSTER_BUNDLE_INCOMPLETE' };

  const document = bundle.document;
  const validation = validateCreativeDocument(document);
  if (!validation.valid) return { ok: false, error: `POSTER_BUNDLE_DOCUMENT_INVALID: ${validation.errors.join(' ')}` };
  if (bundle.documentId !== document.id || bundle.documentKind !== document.kind || bundle.revision !== document.revision)
    return { ok: false, error: 'POSTER_BUNDLE_HEADER_MISMATCH' };

  // The layer list is derived, so it must still agree with the document it was derived from.
  // Carrying the same facts twice is only safe if the copies are checked against each other.
  if (canonical(bundle.layers) !== canonical(posterLayersFromDocument(document)))
    return { ok: false, error: 'POSTER_BUNDLE_LAYERS_INCONSISTENT' };

  if (bundle.digest !== await contentDigest(document, bundle.layers))
    return { ok: false, error: 'POSTER_BUNDLE_DIGEST_MISMATCH' };

  if (bundle.render !== undefined) {
    const render = bundle.render;
    if (!render || typeof render.bytesBase64 !== 'string') return { ok: false, error: 'POSTER_BUNDLE_RENDER_UNREADABLE' };
    let bytes: Uint8Array;
    try { bytes = decodeBase64(render.bytesBase64); } catch { return { ok: false, error: 'POSTER_BUNDLE_RENDER_UNREADABLE' }; }
    if (bytes.length !== render.byteLength) return { ok: false, error: 'POSTER_BUNDLE_RENDER_LENGTH_MISMATCH' };
    if (await sha256Hex(bytes) !== render.digest) return { ok: false, error: 'POSTER_BUNDLE_RENDER_DIGEST_MISMATCH' };
  }

  return { ok: true, document, bundle: bundle as PosterBundle, renderIncluded: bundle.render !== undefined };
}
