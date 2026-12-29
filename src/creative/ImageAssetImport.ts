/**
 * Validating an image before it becomes a layer source.
 *
 * This is the step that lets an operator produce a raster layer by hand, and the first point where
 * bytes the user chose enter a document. The checks here are about not recording something untrue:
 * a document that claims image/png for a file that is not a PNG would hand a renderer the wrong
 * decoder, and the bridge cannot catch it — it compares the document's media type against the
 * stored payload's, and both come from this one declaration.
 *
 * Nothing here touches the DOM, so every rule is verifiable headlessly. Reading the file is the
 * caller's job.
 */
import { encodeBase64 } from './PosterBundle';
import type { AssetType } from '../types/project';

/** 16 MiB of source image. Bounded here as well as in the bridge, so an oversized file is refused
 * before it is encoded rather than after, and the operator is told which file was too big. */
export const MAX_IMPORT_IMAGE_BYTES = 16 * 1024 * 1024;

interface ImageSignature { mediaType: string; matches: (bytes: Uint8Array) => boolean }

const startsWith = (bytes: Uint8Array, prefix: number[], offset = 0): boolean =>
  prefix.every((byte, index) => bytes[offset + index] === byte);

/**
 * The declared type of a picked file is metadata from the operating system, not evidence. These
 * read the bytes instead.
 */
const SIGNATURES: ImageSignature[] = [
  { mediaType: 'image/png', matches: (bytes) => startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  { mediaType: 'image/jpeg', matches: (bytes) => startsWith(bytes, [0xff, 0xd8, 0xff]) },
  { mediaType: 'image/gif', matches: (bytes) => startsWith(bytes, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || startsWith(bytes, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]) },
  // RIFF....WEBP: the four size bytes between the two markers are not part of the signature.
  { mediaType: 'image/webp', matches: (bytes) => bytes.length >= 12 && startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8) },
];

export const sniffImageMediaType = (bytes: Uint8Array): string | null =>
  SIGNATURES.find((signature) => signature.matches(bytes))?.mediaType ?? null;

/** The formats a layer source may claim. Import only ever records one of these, but a document can
 * be edited by hand, so anything that builds an image source from a document checks against it. */
export const RASTER_LAYER_MEDIA_TYPES: readonly string[] = SIGNATURES.map((signature) => signature.mediaType);

/**
 * SVG is refused rather than simply unrecognised. It is a document format that can carry script and
 * external references, so accepting it as a layer source would put active content into a poster
 * that is later rendered and exported. Raster formats cannot do that. This is a deliberate
 * exclusion, not a gap waiting to be filled.
 */
const looksLikeSvg = (bytes: Uint8Array): boolean => {
  const head = new TextDecoder('utf-8', { fatal: false }).decode(bytes.slice(0, 256)).trimStart().toLowerCase();
  return head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'));
};

export interface ImageImportInput { fileName: string; bytes: Uint8Array; declaredType?: string }

export interface PreparedImageImport {
  name: string;
  mediaType: string;
  bytesBase64: string;
  assetType: AssetType;
  /** Set when the file's declared type disagreed with its bytes. The bytes win; this records that
   * the disagreement happened so a caller can say so rather than pretend the file was as labelled. */
  declaredTypeMismatch?: string;
}

export type ImageImportResult =
  | { ok: true; prepared: PreparedImageImport }
  | { ok: false; error: string };

export function prepareImageAssetImport(input: ImageImportInput, assetType: AssetType = 'graphic'): ImageImportResult {
  if (!(input.bytes instanceof Uint8Array) || input.bytes.length === 0) return { ok: false, error: 'IMAGE_IMPORT_EMPTY' };
  if (input.bytes.length > MAX_IMPORT_IMAGE_BYTES) return { ok: false, error: 'IMAGE_IMPORT_TOO_LARGE' };
  if (looksLikeSvg(input.bytes)) return { ok: false, error: 'IMAGE_IMPORT_SVG_REFUSED' };

  const mediaType = sniffImageMediaType(input.bytes);
  // An unrecognised file is refused rather than imported under its declared type: trusting the
  // label is exactly how a document comes to claim a format its bytes do not have.
  if (!mediaType) return { ok: false, error: 'IMAGE_IMPORT_UNRECOGNISED_FORMAT' };

  const name = (input.fileName ?? '').trim() || 'Imported image';
  const declared = input.declaredType?.trim().toLowerCase();
  const prepared: PreparedImageImport = {
    name, mediaType, bytesBase64: encodeBase64(input.bytes), assetType,
    ...(declared && declared !== mediaType ? { declaredTypeMismatch: declared } : {}),
  };
  return { ok: true, prepared };
}
