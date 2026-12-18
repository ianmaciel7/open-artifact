/** Hosted snapshot transfer currently supports native artifacts with portable files.
 * Instance eligibility is checked by the host: managed stores cannot be silently skipped.
 */
const HOSTED_FILE_COPY_TYPES = new Set(['page', 'design', 'design-system', 'slides', 'whiteboard', 'data', 'motion']);

export function isHostedFileCopyType(type: string): boolean {
  return HOSTED_FILE_COPY_TYPES.has(type);
}
