/** Node composition adapter for the private Page text preview helper. Not a route. */
import { attestPageText, planPageText } from '@openartifactsai/server-sdk/frame/page-text-witness';
import { prepareOwnerPageTextPreview as prepareCore } from '../core/app/page-text-preview.ts';
type CoreArgs = Parameters<typeof prepareCore>;
export function prepareOwnerPageTextPreview(...args: [CoreArgs[0], CoreArgs[1], CoreArgs[2], CoreArgs[3]]) {
  return prepareCore(...args, (bytes,target,replacement) => {
    const witness=attestPageText(bytes,target);
    const plan=planPageText(bytes,target,replacement);
    return {sourceSha:witness.sourceSha,base:plan.if_match,candidateSha:plan.candidateSha,oldText:witness.oldText};
  });
}
