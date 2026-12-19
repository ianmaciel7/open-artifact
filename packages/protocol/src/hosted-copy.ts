import { TYPE_ID } from './refs.ts';

/** Portable native types supported by older `copyPortableArtifacts` hosts. */
const HOSTED_PORTABLE_COPY_TYPES = new Set(['page', 'design', 'design-system', 'slides', 'whiteboard', 'data', 'motion']);

/** All 9 built-in native artifact types supported for hosted copy. */
const HOSTED_NATIVE_COPY_TYPES = new Set(['page', 'design', 'design-system', 'slides', 'whiteboard', 'data', 'motion', 'docs', 'sheets']);

export function isHostedPortableCopyType(type: string): boolean {
  return HOSTED_PORTABLE_COPY_TYPES.has(type);
}

export function isHostedNativeCopyType(type: string): boolean {
  return HOSTED_NATIVE_COPY_TYPES.has(type);
}

export function isHostedNonPageNativeCopyType(type: string): boolean {
  return HOSTED_NATIVE_COPY_TYPES.has(type) && type !== 'page';
}

/** Hosted file-backed copy supports all 9 built-in native types and published custom SiteTypes. */
export function isHostedFileCopyType(type: string): boolean {
  return typeof type === 'string' && (HOSTED_NATIVE_COPY_TYPES.has(type) || TYPE_ID.test(type));
}
