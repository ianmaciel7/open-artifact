/**
 * A site's own sections of the library page's Settings tab, drawn with the page's settings blocks: Types (the types
 * published to the site that the person may list, each a link to its page, and whether they may publish here) and Trash
 * (Restore, and the owner's Delete forever after a confirmation; Empty trash, after a confirmation that says how many;
 * how long the site keeps it). The models of this browser
 * are the page's shared sections (site-library.ts's `siteSettings`). Every result is a line in its section.
 */

import {
  Dialog,
  SettingsGroup,
  SettingsNote,
  SettingsRow,
  SettingsButton,
  usePage,
  type SettingsSectionEntry,
} from '@openartifactsai/library-page';
import type { LinkSiteType, SiteTypesResult, SiteTypeVisibility } from '@openartifactsai/protocol';
import { Shapes, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ago } from '../../lib/format.ts';
import { locale, t, type MessageKey } from '../../lib/i18n.ts';
import { createSiteTypesApi, typePageHref } from '../../lib/site-types.ts';
import { confirmEmptyTrash, loadTrash, purgeTrashed, restoreTrashed, startEmptyTrash } from '../actions.ts';
import { homeBoot } from '../host.ts';
import type { SiteSection } from '../site-library.ts';
import { useHome } from '../store.ts';
import { emptyTrashTitle, keepNote, offersEmptyTrash, offersPurge, trashRows, type TrashRow } from '../trash.ts';
import { siteStore } from './SiteHome.tsx';

const siteTypes = createSiteTypesApi();

/** A type's visibility, in words. */
export const VISIBILITY_LABEL: Record<SiteTypeVisibility, MessageKey> = { private: 'siteTypePrivate', link: 'siteTypeLink', site: 'siteTypeSite' };

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Two sentences in a row: a space between them in English, none in Chinese. */
const sentences = (...parts: readonly (string | null | undefined)[]): string => parts.filter(Boolean).join(locale.startsWith('zh') ? '' : ' ');

/** Who published a type, in words. */
export const publisherName = (type: Pick<LinkSiteType, 'publisher'>): string => type.publisher.name ?? t('siteTypeUnnamedPublisher');

/** One type of the site: its name (a link to its page), version, who sees it, what it is, who published it when. */
function SiteTypeRow({ type }: { type: LinkSiteType }) {
  return (
    <SettingsRow
      data-site-type-row={type.id}
      label={
        <>
          <a href={typePageHref(type.id)} data-site-type={type.id} className="oa-set-link">
            {type.name}
          </a>{' '}
          <span className="oa-set-tag">v{type.version}</span> <span className="oa-set-tag">{t(VISIBILITY_LABEL[type.visibility])}</span>
          {type.unpublished && (
            <>
              {' '}
              <span className="oa-set-tag" data-tone="warning">
                {t('siteTypeDelisted')}
              </span>
            </>
          )}
        </>
      }
      hint={type.description || undefined}
      detail={<span className="oa-set-hint">{t('siteTypeBy', { name: publisherName(type), when: type.updatedAt ? ago(type.updatedAt) : '' })}</span>}
    />
  );
}

/** Settings → Types: the site's types the person may list, and whether they may publish here. */
function TypesSection() {
  const nativeTypes = usePage((state) => state.types);
  const [result, setResult] = useState<SiteTypesResult | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    siteTypes.list().then(setResult, (e: unknown) => setError(errorText(e)));
  }, []);
  if (error) return <SettingsNote tone="danger">{error}</SettingsNote>;
  if (!result) return <SettingsNote>{t('loading')}</SettingsNote>;
  return (
    <div data-home-site-types="" className="oa-set-stack">
      <h3>{locale === 'zh-CN' ? '内置类型' : 'Built-in types'}</h3>
      <SettingsGroup>
        {nativeTypes.map((type) => <SettingsRow key={type.id} label={type.title} hint={type.description}>
          <SettingsButton onClick={() => siteStore.getState().create(type.id)}>{locale === 'zh-CN' ? '创建' : 'Create'}</SettingsButton>
        </SettingsRow>)}
      </SettingsGroup>
      <h3>{locale === 'zh-CN' ? '已发布的自定义类型' : 'Published custom types'}</h3>
      <SettingsNote>
        {sentences(t('siteTypesNote'), result.publish.allowed ? t('siteTypesYouMayPublish') : result.publish.refusal ? t('siteTypesNoPublish', { why: result.publish.refusal }) : null)}
      </SettingsNote>
      <SettingsGroup>
        {result.types.length ? (
          result.types.map((type) => <SiteTypeRow key={type.uid} type={type} />)
        ) : (
          <SettingsRow label={t('siteTypesEmptyTitle')} hint={t('siteTypesEmpty')} />
        )}
      </SettingsGroup>
    </div>
  );
}

/** One trashed artifact: its title, type, when it went to the trash, Restore and (its owner's) Delete forever. */
function TrashItem({ row }: { row: TrashRow }) {
  const unsupported = useHome((state) => state.purgeUnsupported);
  return (
    <SettingsRow
      data-home-trashed={row.id}
      label={row.title}
      hint={
        <>
          <span className="oa-set-tag">{row.typeTitle}</span> {row.when.kind === 'trashed' ? t('trashedWhen', { when: ago(row.when.at) }) : t('updated', { when: ago(row.when.at) })}
        </>
      }
    >
      {row.mine && (
        <>
          <SettingsButton onClick={() => void restoreTrashed(row, () => void siteStore.getState().changed())}>{t('restore')}</SettingsButton>
          {offersPurge(row, unsupported) && (
            <SettingsButton variant="danger" onClick={() => useHome.getState().setPurging({ id: row.id, title: row.title })}>
              {t('deleteForever')}
            </SettingsButton>
          )}
        </>
      )}
    </SettingsRow>
  );
}

/** Settings → Trash: what is in it (read again when the library changes), and how long it stays when the site says. */
function TrashSection() {
  const trash = useHome((state) => state.trash);
  const failed = useHome((state) => state.trashError);
  const note = useHome((state) => state.trashNote);
  const changes = usePage((s) => s.changes);
  useEffect(() => {
    void loadTrash();
  }, [changes]);
  // A result belongs to the visit of the section it was said in.
  useEffect(() => () => useHome.getState().setTrashNote(null), []);
  const unsupported = useHome((state) => state.purgeUnsupported);
  const busy = useHome((state) => state.emptyBusy);
  const kept = keepNote(homeBoot.cloud?.trashDays);
  const rows = trash === null ? null : trashRows(trash);
  return (
    <div data-home-trash="" className="oa-set-stack">
      <SettingsNote>
        {sentences(t('trashNote'), kept && t(kept.key, kept.vars))}
      </SettingsNote>
      {note && (
        <SettingsNote tone={note.tone} {...(note.tone === 'success' ? { role: 'status' } : {})}>
          {t(note.said.key, note.said.vars)}
        </SettingsNote>
      )}
      {failed && <SettingsNote tone="danger">{t('couldNotLoad', { error: failed })}</SettingsNote>}
      {rows === null ? (
        failed ? null : <SettingsNote>{t('loading')}</SettingsNote>
      ) : (
        <SettingsGroup
          action={
            unsupported ? undefined : (
              <SettingsButton variant="danger" data-home-empty-trash="" disabled={!offersEmptyTrash(rows, unsupported, busy)} onClick={() => void startEmptyTrash()}>
                {t('emptyTrash')}
              </SettingsButton>
            )
          }
        >
          {rows.length ? rows.map((row) => <TrashItem key={row.id} row={row} />) : <SettingsRow hint={t('trashEmpty')} />}
        </SettingsGroup>
      )}
    </div>
  );
}

/** "Delete forever?": says it cannot be undone and that the people it was shared with lose it. Cancel has the keyboard. */
export function PurgeDialog() {
  const purging = useHome((state) => state.purging);
  if (!purging) return null;
  const close = (): void => useHome.getState().setPurging(null);
  const title = t('purgeTitle', { title: purging.title });
  return (
    <Dialog label={title} onClose={close}>
      <h2>{title}</h2>
      <p>{t('purgeBody')}</p>
      <div className="oa-dialog-actions">
        <button type="button" className="oa-btn" onClick={close}>
          {t('cancel')}
        </button>
        <button
          type="button"
          className="oa-btn"
          data-danger="true"
          onClick={() => {
            void purgeTrashed(purging);
            close();
          }}
        >
          {t('deleteForever')}
        </button>
      </div>
    </Dialog>
  );
}

/**
 * "Empty trash?": how many the preview found, that it cannot be undone and that what is restored or trashed from now on
 * is kept. Cancel comes first and has the keyboard; Escape closes it.
 */
export function EmptyTrashDialog() {
  const emptying = useHome((state) => state.emptying);
  if (!emptying) return null;
  const close = (): void => useHome.getState().setEmptying(null);
  const title = emptyTrashTitle(emptying.count);
  const label = t(title.key, title.vars);
  return (
    <Dialog label={label} onClose={close}>
      <h2>{label}</h2>
      <p>{t('emptyTrashBody')}</p>
      <div className="oa-dialog-actions">
        <button type="button" className="oa-btn" onClick={close}>
          {t('cancel')}
        </button>
        <button type="button" className="oa-btn" data-danger="true" data-home-empty-trash-confirm="" onClick={() => void confirmEmptyTrash(() => void siteStore.getState().changed())}>
          {t('emptyTrashConfirm')}
        </button>
      </div>
    </Dialog>
  );
}

const ICON = { size: 16, strokeWidth: 1.6, 'aria-hidden': true } as const;

/** The Settings tab's sections on a site, in the order `siteSections` gives them. */
export function siteSettingsSections(sections: readonly SiteSection[]): SettingsSectionEntry[] {
  return sections.map((section): SettingsSectionEntry => {
    switch (section) {
      case 'types':
        return { id: 'types', label: t('types'), icon: <Shapes {...ICON} />, description: t('siteTypesSub'), render: () => <TypesSection /> };
      case 'trash':
        return { id: 'trash', label: t('trash'), icon: <Trash2 {...ICON} />, description: t('trashSub'), render: () => <TrashSection /> };
      default:
        return section;
    }
  });
}
