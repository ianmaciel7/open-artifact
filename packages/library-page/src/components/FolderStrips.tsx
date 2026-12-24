/**
 * The strips at the top of a folder's page on this computer's library: the artifacts of the folder's source suggested
 * for it (`folders.suggestions`), each to add (a move into the folder) or pass over (`folders.suggestions.dismiss`); and
 * the shares that have artifacts here not sent yet, each with Send now. A site's library has neither.
 */
import type { FolderSuggestion, FolderSuggestionsResponse } from '@openartifactsai/protocol';
import { useCallback, useEffect, useState } from 'react';
import { usePageEnv } from '../env.tsx';
import { siteLabel } from '../filters.ts';
import { sourceName, waitingShares } from '../folder-sharing.ts';
import type { Translate } from '../i18n.ts';
import type { PageFolder } from '../library/routes.ts';
import { TypeIcon } from '../look.tsx';
import { errorText } from '../settings/shared.tsx';
import { usePage } from '../store.ts';

/** The artifacts suggested for a folder: how many, then the list once asked for. */
function SuggestedStrip({ folder, t }: { folder: PageFolder; t: Translate }) {
  const { api } = usePageEnv();
  const move = usePage((s) => s.move);
  const showToast = usePage((s) => s.showToast);
  const changed = usePage((s) => s.changed);
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<FolderSuggestion[] | null>(null);
  const [busy, setBusy] = useState(false);
  const count = folder.suggested ?? 0;
  const call = api.folders?.call;
  const read = useCallback(async () => {
    if (!call) return;
    try {
      const out = (await call.call(api.folders, 'folders.suggestions', { query: { id: folder.id } })) as FolderSuggestionsResponse;
      setList(out.suggestions);
    } catch (error) {
      showToast(t('action.failed', { message: errorText(error) }), 'error');
    }
  }, [call, api.folders, folder.id, showToast, t]);
  // The list follows the count the folder says (it changes as artifacts come and go).
  useEffect(() => {
    if (open) void read();
  }, [open, count, read]);
  if (count <= 0 || !call) return null;
  const add = async (ids: string[]) => {
    setBusy(true);
    try {
      for (const id of ids) if (!(await move({ kind: 'artifact', id }, folder.id))) break;
    } finally {
      setBusy(false);
    }
  };
  const pass = async (ids: string[]) => {
    setBusy(true);
    try {
      await call.call(api.folders, 'folders.suggestions.dismiss', { body: { id: folder.id, artifacts: ids } });
      setList((now) => (now ? now.filter((one) => !ids.includes(one.id)) : now));
      showToast(t('fs.passed'));
      await changed();
    } catch (error) {
      showToast(t('action.failed', { message: errorText(error) }), 'error');
    } finally {
      setBusy(false);
    }
  };
  const ids = (list ?? []).map((one) => one.id);
  return (
    <section className="oa-fs-strip" data-testid="folder-suggested" data-count={count} aria-label={count === 1 ? t('fs.suggestedOne') : t('fs.suggested', { count: String(count) })}>
      <div className="oa-fs-strip-head">
        <div className="oa-fs-strip-text">
          <div className="oa-fs-strip-title">{count === 1 ? t('fs.suggestedOne') : t('fs.suggested', { count: String(count) })}</div>
          <div className="oa-fs-strip-hint">{t('fs.suggestedFrom', { source: sourceName(folder.source, t) })}</div>
        </div>
        <div className="oa-fs-strip-actions">
          {open && list !== null && list.length > 1 && (
            <>
              <button type="button" className="oa-btn" disabled={busy} data-testid="folder-suggested-add-all" onClick={() => void add(ids)}>
                {t('fs.addAll')}
              </button>
              <button type="button" className="oa-btn" disabled={busy} data-testid="folder-suggested-pass-all" onClick={() => void pass(ids)}>
                {t('fs.passAll')}
              </button>
            </>
          )}
          <button type="button" className="oa-btn" aria-expanded={open} data-testid="folder-suggested-review" onClick={() => setOpen(!open)}>
            {open ? t('fs.hide') : t('fs.review')}
          </button>
        </div>
      </div>
      {open && list !== null && (
        <ul className="oa-fs-strip-list">
          {list.map((one) => (
            <li key={one.id} data-suggested={one.id}>
              <TypeIcon type={one.type} size={16} />
              <span className="oa-fs-strip-name">{one.title}</span>
              <button type="button" className="oa-btn" data-primary="true" disabled={busy} data-testid="folder-suggested-add" onClick={() => void add([one.id])}>
                {t('fs.add')}
              </button>
              <button type="button" className="oa-btn" disabled={busy} data-testid="folder-suggested-pass" onClick={() => void pass([one.id])}>
                {t('fs.pass')}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The shares with artifacts here not sent yet: one line each, with Send now. */
function UnsentStrips({ folder, byId, t }: { folder: PageFolder; byId: ReadonlyMap<string, PageFolder>; t: Translate }) {
  const sending = usePage((s) => s.sending);
  const sendFolder = usePage((s) => s.sendFolder);
  const waiting = waitingShares(folder, byId);
  if (waiting.length === 0) return null;
  return (
    <>
      {waiting.map((one) => {
        const owner = byId.get(one.folder);
        const busy = sending[`${one.folder} ${one.site}`] === true;
        const site = siteLabel(t, one.site);
        return (
          <section key={`${one.folder} ${one.site}`} className="oa-fs-strip" data-testid="folder-unsent" data-site={one.site} data-folder={one.folder} data-count={one.unsent}>
            <div className="oa-fs-strip-head">
              <div className="oa-fs-strip-text">
                <div className="oa-fs-strip-title">{one.unsent === 1 ? t('fs.unsentStripOne', { site }) : t('fs.unsentStrip', { count: String(one.unsent), site })}</div>
                <div className="oa-fs-strip-hint">{t('fs.unsentWait')}</div>
              </div>
              <div className="oa-fs-strip-actions">
                <button type="button" className="oa-btn" data-primary="true" disabled={busy || !owner} data-testid="folder-unsent-send" onClick={() => owner && void sendFolder(owner, one.site)}>
                  {busy && <span className="oa-spinner" aria-hidden="true" />}
                  {busy ? t('fs.updating') : t('fs.send')}
                </button>
              </div>
            </div>
          </section>
        );
      })}
    </>
  );
}

/** The strips of a folder's page on this computer's library. */
export function FolderStrips({ folder, byId, t }: { folder: PageFolder; byId: ReadonlyMap<string, PageFolder>; t: Translate }) {
  return (
    <>
      <SuggestedStrip key={folder.id} folder={folder} t={t} />
      <UnsentStrips folder={folder} byId={byId} t={t} />
    </>
  );
}
