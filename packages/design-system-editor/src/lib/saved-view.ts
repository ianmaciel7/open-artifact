/**
 * The files as the server will hold them once the next save lands: the
 * working copy, except files left in the conflict bar (the save does not
 * write them), which count with the server's text. Generated files
 * (`tokens.css`, `manifest.json`, `api/**`) are built from this view, so they
 * never describe tokens or an index the save leaves out.
 */

import { fromDisk, type FilesState } from '../state/files.ts';

export function savedView(state: Pick<FilesState, 'texts' | 'server'>, conflicted: ReadonlySet<string>): FilesState['texts'] {
  if (!conflicted.size) return state.texts;
  const texts = { ...state.texts };
  for (const path of conflicted) {
    const server = state.server[path];
    if (server === undefined) delete texts[path];
    else texts[path] = fromDisk(path, server);
  }
  return texts;
}
