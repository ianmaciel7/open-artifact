/**
 * On a folder's page of this computer's library: its references and handoff checkpoint, read only and closed to one
 * line, as the folder's instructions are (`FolderInstructions`), with the same look. Not there at all for a folder with
 * neither. What it shows is `folder-handoff.ts`; Copy handoff summary copies the text `open-artifacts folder handoff`
 * prints. Nothing here opens, changes or reads a referenced artifact: references and the checkpoint are set with the
 * CLI or `folders.update`.
 */
import { folderHandoffView, handoffSourceWords, refLabel, roleWord, stateWord } from '../folder-handoff.ts';
import type { Translate } from '../i18n.ts';
import type { PageFolder } from '../library/routes.ts';
import { usePage } from '../store.ts';
import { since, useNow } from '../time.ts';

export function FolderHandoff({ folder, t }: { folder: PageFolder; t: Translate }) {
  const showToast = usePage((s) => s.showToast);
  const now = useNow();
  const view = folderHandoffView(folder);
  if (!view) return null;
  const { refs, checkpoint, summary } = view;
  const copy = () => {
    if (!summary) return;
    const failed = () => showToast(t('fh.copyFailed'), 'error');
    const done = navigator.clipboard?.writeText(summary);
    if (!done) return failed();
    done.then(() => showToast(t('fh.copied')), failed);
  };
  return (
    <details className="oa-fs-instructions" data-testid="folder-handoff">
      <summary>{t('fh.title')}</summary>
      {refs.length > 0 && (
        <section data-testid="folder-handoff-refs" aria-label={t('fh.refs')}>
          <p>{t('fh.refs')}</p>
          {refs.map((group) => (
            <div key={group.role} data-role={group.role}>
              <p>{roleWord(group.role, t)}</p>
              <ul>
                {group.refs.map((ref) => {
                  const state = stateWord(ref.state, t);
                  return (
                    <li key={ref.artifact} data-artifact={ref.artifact} data-state={ref.state} dir="auto">
                      {refLabel(ref)}
                      {state && ` · ${state}`}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </section>
      )}
      {checkpoint && (
        <section data-testid="folder-handoff-checkpoint" aria-label={t('fh.checkpoint', { time: since(checkpoint.at, now, t) })}>
          <p title={checkpoint.at}>{t('fh.checkpoint', { time: since(checkpoint.at, now, t) })}</p>
          <p dir="auto">
            {t('fh.next')}: {checkpoint.next}
          </p>
          <p>{t('fh.decisions')}</p>
          {checkpoint.decisions.length ? (
            <ul>
              {checkpoint.decisions.map((item, i) => (
                <li key={i} dir="auto">
                  {item}
                </li>
              ))}
            </ul>
          ) : (
            <p>{t('fh.none')}</p>
          )}
          <p>{t('fh.questions')}</p>
          {checkpoint.questions.length ? (
            <ul>
              {checkpoint.questions.map((item, i) => (
                <li key={i} dir="auto">
                  {item}
                </li>
              ))}
            </ul>
          ) : (
            <p>{t('fh.none')}</p>
          )}
          <p>{checkpoint.sources.length ? t('fh.sources') : t('fh.noSources')}</p>
          {checkpoint.sources.length > 0 && (
            <ul>
              {checkpoint.sources.map((source) => (
                <li key={source.artifact} data-artifact={source.artifact} data-state={source.state} data-since={source.sinceCheckpoint} dir="auto">
                  {[refLabel(source), ...handoffSourceWords(source, t)].join(' · ')}
                </li>
              ))}
            </ul>
          )}
          <p>{t('fh.hint')}</p>
          <button type="button" className="oa-btn" data-testid="folder-handoff-copy" onClick={copy}>
            {t('fh.copy')}
          </button>
        </section>
      )}
    </details>
  );
}
