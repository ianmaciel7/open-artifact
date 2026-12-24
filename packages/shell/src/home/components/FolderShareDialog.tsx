/**
 * A library folder's Share dialog on a site's home page (the library page's Share… on a folder): the people it is
 * shared with (Add people, each one's role, Remove access), its general access (only them, or anyone with one of its
 * links), each role's link (Copy link, on or off, reset), the people who came in through its links (`guests`, for
 * its owner: Remove), and the people who have it through a folder above (read only, naming that folder). "Anyone with
 * the link" reads "Anyone signed in with the link" when the view says the site's links need a signed-in person
 * (`signIn`, `OA_GUESTS=false`), as the artifact's Share panel words it. Drawn with the Share panel's own parts (components/CloudShare.tsx). A change is made at
 * once, as in the Share panel; the library page reads the list again after it. Someone who may not change it (anyone
 * but its owner) sees it as words. As in the Share panel, Add people takes only the kinds of people the site allows
 * (`FolderShareView.people`), and a member of another kind is shown as having no access.
 */

import type { ShareRequest } from '@openartifactsai/protocol';
import { ConfirmDialog, Dialog } from '@openartifactsai/ui';
import { Link } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AddPeople, Circle, CloudAccess, CloudOwnerRow, CopyLinkButton, GuestRow, Label, LayersContext, LinkRow, MemberRow, ROLE_NAME, ROW, type AskSpec, type Layers, type ShareActions } from '../../components/CloudShare.tsx';
import { peopleKindsOf } from '../../lib/cloud.ts';
import { copyText } from '../../lib/format.ts';
import { applyFolderShareChange, FOLDER_ACCESS, folderGuests, folderShareAsView, folderShareChange, inheritedAccess, readFolderShare, sendFolderShare } from '../../lib/folder-share.ts';
import { t } from '../../lib/i18n.ts';
import { ROLES } from '../../shell/model.ts';
import type { FolderShareView } from '@openartifactsai/protocol';
import { homeBoot } from '../host.ts';
import { useHome, type SharingFolder } from '../store.ts';
import { siteStore } from './SiteHome.tsx';

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The dialog, open while the home page's store names a folder to share. */
export function FolderShareDialog() {
  const folder = useHome((state) => state.sharingFolder);
  const close = (): void => useHome.getState().setSharingFolder(null);
  // Kept while the dialog fades out, so its words stay.
  const [shown, setShown] = useState<SharingFolder | null>(folder);
  useEffect(() => {
    if (folder) setShown(folder);
  }, [folder]);
  const menus = useRef(new Set<string>());
  const menuEscapedAt = useRef(0);
  const [asking, setAsking] = useState<AskSpec | null>(null);
  const layers = useMemo<Layers>(
    () => ({
      menu(id, isOpen, reason) {
        if (isOpen) menus.current.add(id);
        else menus.current.delete(id);
        if (!isOpen && reason === 'escape-key') menuEscapedAt.current = performance.now();
      },
      ask: (spec) => setAsking(spec),
    }),
    [],
  );
  return (
    <Dialog
      open={!!folder}
      onOpenChange={(open) => {
        if (open) return;
        // An open menu, and the confirm box over the dialog, take the Escape (or the press outside them) first.
        if (asking || menus.current.size || performance.now() - menuEscapedAt.current < 250) return;
        close();
      }}
      onOpenChangeComplete={(open) => {
        if (!open) {
          setShown(null);
          setAsking(null);
        }
      }}
      title={shown ? t('folderShareTitle', { name: shown.name }) : ''}
      className="w-[min(460px,calc(100vw-2rem))] text-[13px]"
    >
      <div data-folder-share-dialog={shown?.id ?? ''}>
        <LayersContext.Provider value={layers}>{shown ? <FolderShareBody key={shown.id} folder={shown} /> : null}</LayersContext.Provider>
      </div>
      {/* Inside the dialog: a dialog over it, which Escape closes first. */}
      <ConfirmDialog
        open={!!asking}
        onOpenChange={(open) => !open && setAsking(null)}
        title={asking?.title ?? ''}
        description={asking?.body}
        confirmLabel={asking?.ok}
        cancelLabel={t('cancel')}
        danger
        initialFocus="cancel"
        onConfirm={() => {
          const spec = asking;
          setAsking(null);
          spec?.run();
        }}
      />
    </Dialog>
  );
}

/** What the dialog shows: read when it opens, changed by its parts. */
function FolderShareBody({ folder }: { folder: SharingFolder }) {
  const [view, setView] = useState<FolderShareView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const viewRef = useRef<FolderShareView | null>(null);
  viewRef.current = view;
  useEffect(() => {
    let live = true;
    readFolderShare(folder.id).then(
      (next) => live && setView(next),
      (failure) => live && setError(t('folderShareLoadFailed', { error: errorText(failure) })),
    );
    return () => {
      live = false;
    };
  }, [folder.id]);

  const share = useMemo<ShareActions>(() => {
    let copyTimer: ReturnType<typeof setTimeout> | undefined;
    /** Sends a change; on success the site's view replaces what is shown, and the library page reads its list again. */
    const send = async (request: Omit<ShareRequest, 'id'>, before: FolderShareView | null): Promise<boolean> => {
      setError(null);
      try {
        setView(await sendFolderShare(folder.id, folderShareChange(request)));
        void siteStore.getState().changed();
        return true;
      } catch (failure) {
        if (before) setView(before);
        setError(t('folderShareFailed', { error: errorText(failure) }));
        return false;
      }
    };
    return {
      me: homeBoot.cloud?.user?.id,
      copied,
      copy(which, url) {
        void copyText(url).then(() => {
          setCopied(which);
          clearTimeout(copyTimer);
          copyTimer = setTimeout(() => setCopied(null), 1600);
        });
      },
      // People and general access show at once, and go back when the site refuses.
      async change(request) {
        const before = viewRef.current;
        if (before) setView(applyFolderShareChange(before, folderShareChange(request)));
        return send(request, before);
      },
      send: (request) => send(request, null),
    };
  }, [folder.id, copied]);

  if (!view) {
    return error ? (
      <div role="alert" className="text-xs text-danger">
        {error}
      </div>
    ) : (
      <div className="py-2 text-xs text-fg-muted">{t('loading')}</div>
    );
  }
  const cloud = view.cloud;
  const asView = folderShareAsView(view);
  const manage = cloud.canManage;
  const role = folder.role ?? 'viewer';
  const above = inheritedAccess(view.inherited);
  const kinds = peopleKindsOf(view.people);
  const linksShown = cloud.access === 'link' && ROLES.some((r) => asView.links[r]);
  const guests = manage ? folderGuests(view) : [];
  const signedInOnly = view.signIn === true;
  return (
    <div data-folder-share={manage ? 'manage' : 'read'}>
      {manage ? <AddPeople share={share} kinds={kinds} /> : null}
      <Label>{t('peopleWithAccess')}</Label>
      <CloudOwnerRow cloud={cloud} share={share} />
      {cloud.members.map((member) => (
        <MemberRow key={member.id} member={member} canManage={manage} share={share} removeBody={t('folderRemoveMemberBody')} kinds={kinds} />
      ))}
      {manage && !cloud.members.length ? <div className="pb-0.5 pt-1.5 text-xs text-fg-muted">{t('noMembers')}</div> : null}
      {guests.length ? (
        <section data-folder-guests="">
          <Label>{t('joinedPeople')}</Label>
          {guests.map((guest) => (
            <GuestRow key={guest.id} guest={guest} removeBody={t('folderRemoveGuestBody')} remove={() => void share.send({ guests: { [guest.id]: null } })} />
          ))}
        </section>
      ) : null}
      {above.length ? (
        <section data-folder-inherited="">
          <Label>{t('folderInherited')}</Label>
          {above.map((from) => (
            <div key={from.id} data-folder-inherited-from={from.id}>
              <div className="mb-0.5 text-xs font-medium text-fg-muted">{t('folderInheritedFrom', { name: from.name })}</div>
              {from.members.map((member) => (
                <MemberRow key={member.id} member={member} canManage={false} share={share} kinds={kinds} />
              ))}
              {from.link ? (
                <div className={ROW}>
                  <Circle>
                    <Link className="size-4" />
                  </Circle>
                  <div className="min-w-0 flex-1 truncate">{t('folderInheritedLink', { name: from.name })}</div>
                </div>
              ) : null}
            </div>
          ))}
          <p className="mb-0 mt-1 text-xs text-fg-muted">{t('folderInheritedNote')}</p>
        </section>
      ) : null}
      <Label>{t('generalAccess')}</Label>
      <CloudAccess
        access={cloud.access}
        options={FOLDER_ACCESS}
        share={share}
        canManage={manage}
        names={signedInOnly ? { link: 'accessLinkSignedIn' } : {}}
        notes={{ restricted: 'folderAccessRestrictedSub', link: signedInOnly ? 'folderAccessLinkSignedInSub' : 'folderAccessLinkSub' }}
      />
      {linksShown ? (
        <>
          <Label>{t('inviteLinks')}</Label>
          {ROLES.map((r) => (
            <LinkRow key={r} role={r} view={asView} share={share} manage={manage} />
          ))}
        </>
      ) : null}
      {!manage ? (
        <>
          <p className="mb-0 mt-3 text-fg-muted">{t('folderYourRole', { role: role === 'owner' ? t('owner') : t(ROLE_NAME[role]) })}</p>
          <p className="mb-0 mt-1 text-xs text-fg-muted">{t('onlyOwnerShares')}</p>
        </>
      ) : null}
      {error ? (
        <div role="alert" className="mt-3 text-xs text-danger">
          {error}
        </div>
      ) : null}
      <div className="mt-4 flex justify-end">
        <CopyLinkButton which="folder" url={cloud.url} share={share} />
      </div>
    </div>
  );
}
