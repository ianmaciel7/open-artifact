/**
 * The Share button and its panel, laid out like share dialog: a popover with a caret under the button.
 *
 * - **Share**: on this computer, one card per site the artifact can be shared to (./share/ShareTargets.tsx): this
 *   network first, then the official site, then the sites added here, each with the same blocks. On a site's own
 *   Shell, that site's sharing (./share/CloudShareTab.tsx). On a type server's own Shell, this network's sharing. A
 *   daemon from before sites gets its older sections (./share/legacy.tsx).
 * - **Export**: "send a link instead", the page's formats (`formats`, run
 *   with `export_format`) or a v1 page's downloads (`chrome_exports`), and
 *   last the whole folder as a zip (`artifact.archive`).
 *
 * Above the tabs, for those who may change them, the details card: the artifact's thumbnail and title, and Edit details
 * (./ShareDetails.tsx), which takes the tabs' place while it is open.
 *
 * The Share button carries one mark: how many places the artifact is shared in, listed in its tooltip.
 *
 * Escape closes the confirm box (or a share's confirmation), then an open menu, then Edit details, then the panel.
 */

import { Popover as BasePopover } from '@base-ui/react/popover';
import type { HostDestination } from '@openartifactsai/protocol';
import { ChevronRight, Code, Download, File, FileText, Folder, Image, Presentation, Share2, TriangleAlert, Users, Video, X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, IconButton, Segmented } from '@openartifactsai/ui';
import { mayExport, roleOf, sharePollMs } from '../../lib/cloud.ts';
import { formatKind, type FormatKind } from '../../lib/format.ts';
import { t } from '../../lib/i18n.ts';
import { sharePlaces, type SharePlace } from '../../lib/share-targets.ts';
import { command, exportFormat, requestExports } from '../bridge.ts';
import {
  checkWebShare,
  closeWebShareConfirm,
  downloadArchive,
  publishPanelClosed,
  refreshRemotes,
  refreshShare,
  refreshWebShare,
  sendToDestination,
  shellLink,
  webSharePanelClosed,
} from '../actions.ts';
import { useAgentName, useTitle } from '../hooks.ts';
import { closeShareConfirm, refreshShares, refreshSitesOnce, sharesOffered, sharingPanelClosed } from '../share-actions.ts';
import { DetailsCard, DetailsEditor, useDetailsRights } from './ShareDetails.tsx';
import { whyText } from '../labels.ts';
import { exportEntries, givenLink, hasExportTab, isShared, leastRole, offersArchive } from '../model.ts';
import { useBoot, useShell } from '../store.ts';
import { CloudShareTab } from './share/CloudShareTab.tsx';
import { LanSharing, OlderShareTab } from './share/legacy.tsx';
import { AskBox, CopyButton, LayersContext, ROLE_NAME, type AskSpec, type Layers } from './share/parts.tsx';
import { ShareTargets } from './share/ShareTargets.tsx';

/** A coloured file tile. */
function FileTile({ color, text, size, y }: { color: string; text: string; size: number; y: number }) {
  return (
    <svg viewBox="0 0 22 22" width="22" height="22" aria-hidden="true">
      <rect width="22" height="22" rx="5" fill={color} />
      <text x="11" y={y} textAnchor="middle" fontSize={size} fontWeight="700" fontFamily="ui-sans-serif, system-ui, sans-serif" fill="#fff">
        {text}
      </text>
    </svg>
  );
}

const FORMAT_ICON: Record<FormatKind, ReactNode> = {
  folder: <Folder className="size-[18px]" />,
  pdf: <FileTile color="#e0342b" text="PDF" size={8} y={14.6} />,
  document: <FileTile color="#2b579a" text="W" size={11} y={15.4} />,
  slides: <Presentation className="size-[18px]" />,
  spreadsheet: <FileTile color="#1d7044" text="X" size={11} y={15.4} />,
  image: <Image className="size-[18px]" />,
  html: <Code className="size-[18px]" />,
  video: <Video className="size-[18px]" />,
  text: <FileText className="size-[18px]" />,
  file: <File className="size-[18px]" />,
};

// ---- the Share tab -------------------------------------------------------------------------------------------------

function ShareTab() {
  const boot = useBoot();
  const { view, unsupported } = useShell((state) => state.share);
  const missing = useShell((state) => state.sharing.missing);
  if (view?.cloud) return <CloudShareTab view={view} cloud={view.cloud} />;
  if (boot.cloud) {
    // A cloud host's sharing, not loaded yet (or the host cannot share this type): no "this computer" here.
    return unsupported ? (
      <div className="mt-3">
        <p className="mb-2 mt-0 text-xs text-fg-muted">{t('cannotShareCloud', { type: boot.typeTitle })}</p>
        <CopyButton which="page" url={shellLink()} />
      </div>
    ) : (
      <div className="py-3 text-xs text-fg-muted">{t('loading')}</div>
    );
  }
  if (boot.typeServer && !boot.typeServer.sharePath) {
    return <>
      <div className="mb-2 mt-[18px] text-[13px] text-fg-muted">{t(boot.typeServer.role === 'owner' ? 'onlyThisComputer' : 'inviteLinks')}</div>
      {boot.typeServer.role === 'owner' && <p className="mb-2 text-xs text-fg-muted">{t('standaloneShare')}</p>}
      <CopyButton which="page" url={shellLink()} />
    </>;
  }
  // A type server's own Shell: this network only, through its own share route.
  if (boot.typeServer) return <LanSharing view={view} unsupported={unsupported} />;
  // A daemon from before sites: its older sections.
  if (missing) return <OlderShareTab />;
  return <ShareTargets />;
}

// ---- the Export tab ------------------------------------------------------------------------------------------------

/** One export row: its tile, name and note, and a download arrow or, when it asks first, a chevron. */
function ExportRow({
  kind,
  label,
  description,
  disabled,
  reason,
  more,
  prints,
  onPick,
}: {
  kind: FormatKind;
  label: string;
  description?: string | undefined;
  disabled?: boolean | undefined;
  reason?: string | undefined;
  more?: boolean | undefined;
  /** It opens the browser's print dialog: nothing downloads. */
  prints?: boolean | undefined;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      title={disabled ? reason : undefined}
      data-export-row={label}
      className="flex w-full items-center gap-3 rounded-[10px] px-2 py-1.5 text-left outline-none hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-45 disabled:hover:bg-transparent"
      onClick={() => {
        useShell.getState().closeShare();
        onPick();
      }}
    >
      <span className="grid size-9 shrink-0 place-items-center rounded-[10px] border border-line">{FORMAT_ICON[kind]}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{label}</span>
        {description ? <span className="text-xs text-fg-muted">{description}</span> : null}
      </span>
      {more ? <ChevronRight className="size-4 shrink-0 text-fg-muted" /> : prints ? null : <Download className="size-[18px] shrink-0 text-fg-muted" />}
    </button>
  );
}

const NO_DESTINATIONS: HostDestination[] = [];

/** The page's rows, then the folder's zip, then the host's destinations. */
function ExportRows() {
  const standalone = useShell(state => state.boot?.typeServer);
  const report = useShell((state) => state.report);
  const exports = useShell((state) => state.share.exports);
  const agent = useAgentName();
  const boot = useBoot();
  const entries = exportEntries(report);
  const v1 = !entries.length && !!report.exports;
  // A cloud host: the folder's zip only for those who may export.
  const exportable = useShell((state) => !state.boot?.cloud || mayExport(roleOf(state.boot), state.share.view?.cloud?.settings));
  // A declared host's own places to send an export to (never on a cloud host or a type server's own Shell).
  const destinations = useShell((state) => (state.host?.declared && !state.boot?.cloud && !standalone ? state.host.destinations : NO_DESTINATIONS));
  return (
    <div className="-mx-2 mt-2.5">
      {report.hasContent === false ? <div className="px-2 py-2 text-xs text-fg-muted">{t('nothingToExport')}</div> : null}
      {entries.map((entry) => (
        <ExportRow
          key={entry.key}
          kind={formatKind(entry.kind)}
          label={entry.label}
          description={entry.description ?? (entry.prints ? t('printDescription') : entry.interactive ? t('exportOptions') : undefined)}
          disabled={entry.disabled}
          reason={entry.disabledReason ?? whyText(entry.why, agent)}
          more={entry.more}
          prints={entry.prints}
          onPick={() => exportFormat(entry)}
        />
      ))}
      {v1 && exports === null ? <div className="px-2 py-2 text-xs text-fg-muted">{t('loading')}</div> : null}
      {v1
        ? (exports ?? []).map((item) => (
            <ExportRow
              key={item.label}
              kind={formatKind(item.label)}
              label={item.label}
              description={item.description}
              disabled={item.disabled}
              reason={item.disabledReason}
              more={item.more}
              onPick={() => command({ cmd: 'export', label: item.label })}
            />
          ))
        : null}
      {standalone?.role === 'owner' && boot.type === 'docs' ? (
        <ExportRow kind="folder" label={t('archiveLabel')} description={t('archiveDescription')} onPick={() => {
          const link = document.createElement('a');
          link.href = new URL('_api/frame/archive', location.href).href;
          link.download = '';
          link.click();
        }} />
      ) : null}
      {!standalone && exportable && offersArchive(report) ? (
        <ExportRow kind="folder" label={t('archiveLabel')} description={t('archiveDescription')} onPick={() => void downloadArchive()} />
      ) : null}
      {destinations.map((destination) => (
        <ExportRow
          key={`destination:${destination.id}`}
          kind="file"
          label={destination.label}
          description={t('destinationDescription', { agent })}
          onPick={() => void sendToDestination(destination, agent)}
        />
      ))}
    </div>
  );
}

/** The page's warning about sharing it (`shareNotice`). */
function ShareNotice() {
  const notice = useShell((state) => state.report.shareNotice);
  if (!notice) return null;
  return (
    <div role="note" className="mt-3 flex gap-2.5 rounded-lg border border-line bg-surface-2 p-3 text-xs">
      <TriangleAlert className="mt-px size-3.5 shrink-0 text-danger" />
      <p className="m-0 whitespace-pre-wrap break-words">{notice.text}</p>
    </div>
  );
}

function ExportTab() {
  const { view, unsupported } = useShell((state) => state.share);
  const store = useShell.getState();
  if (view?.cloud) {
    const cloud = view.cloud;
    return (
      <>
        <div className="mt-3.5 flex gap-3 rounded-[14px] bg-surface-2 p-4">
          <Users className="mt-0.5 size-4 shrink-0 text-fg-muted" />
          <div className="min-w-0">
            <h3 className="m-0 text-sm font-semibold">{t('sendingTitle')}</h3>
            <p className="mb-3 mt-1 text-fg-muted">{t('sendingBody')}</p>
            <div className="flex flex-wrap gap-2">
              {cloud.canManage ? (
                <Button size="lg" variant="primary" icon={<Users className="size-3.5" />} onClick={() => store.setShareTab('share')}>
                  {t('invitePeople')}
                </Button>
              ) : null}
              <CopyButton which="cloud" url={cloud.url} />
            </div>
          </div>
        </div>
        <ExportRows />
      </>
    );
  }
  const role = view ? leastRole(view) : null;
  // The same link as the title menu's Copy link.
  const given = view ? givenLink(view) : null;
  const note = view
    ? !role
      ? t('allLinksOff')
      : view.lan
        ? t('joinsAs', { role: t(ROLE_NAME[role]).toLowerCase() })
        : t('whereOff')
    : unsupported
      ? t('onlyHereLink')
      : '';
  return (
    <>
      <div className="mt-3.5 flex gap-3 rounded-[14px] bg-surface-2 p-4">
        <Users className="mt-0.5 size-4 shrink-0 text-fg-muted" />
        <div className="min-w-0">
          <h3 className="m-0 text-sm font-semibold">{t('sendingTitle')}</h3>
          <p className="mb-3 mt-1 text-fg-muted">{t('sendingBody')}</p>
          <div className="flex flex-wrap gap-2">
            {view ? (
              <Button size="lg" variant="primary" icon={<Users className="size-3.5" />} onClick={() => store.setShareTab('share')}>
                {t('invitePeople')}
              </Button>
            ) : null}
            {given ? <CopyButton which={given.which} url={given.url} /> : null}
            {!view ? <CopyButton which="page" url={shellLink()} /> : null}
          </div>
          {note ? <p className="mb-0 mt-2.5 text-xs text-fg-muted">{note}</p> : null}
        </div>
      </div>
      <ExportRows />
    </>
  );
}

/** Loads a v1 page's export items into the panel. */
async function loadExports(): Promise<void> {
  const items = await requestExports();
  if (useShell.getState().shareOpen) useShell.getState().patchShare({ exports: items });
}

// ---- the button and the popover ------------------------------------------------------------------------------------

/** The places the artifact is shared in, for the Share button's mark: the panel's view, else the library's, else the older marks. */
function useSharePlaces(): SharePlace[] {
  const local = useShell((state) => !!state.boot && !state.boot.cloud && !state.boot.typeServer);
  const view = useShell((state) => state.sharing.view);
  const summaries = useShell((state) => state.artifact?.shares ?? null);
  const network = useShell((state) => isShared(state.share.view, state.report, state.artifact));
  const webShareUrl = useShell((state) => state.artifact?.webShare?.url ?? null);
  const remoteUrl = useShell((state) => state.artifact?.remote?.url ?? null);
  if (!local) return [];
  return sharePlaces({ view, summaries, network, webShareUrl, remoteUrl });
}

/** The Share panel's popover and its button: the share icon, "Share", and how many places it is shared in. */
export function SharePanel() {
  const boot = useBoot();
  const title = useTitle();
  const open = useShell((state) => state.shareOpen);
  const tab = useShell((state) => state.shareTab);
  const details = useShell((state) => state.shareDetails);
  const rights = useDetailsRights();
  const [detailsSaved, setDetailsSaved] = useState(false);
  const [detailsLeft, setDetailsLeft] = useState(false);
  const error = useShell((state) => state.share.error);
  const unsupported = useShell((state) => state.share.unsupported);
  const view = useShell((state) => state.share.view);
  const artifact = useShell((state) => state.artifact);
  const report = useShell((state) => state.report);
  const missing = useShell((state) => state.sharing.missing);
  const store = useShell.getState();
  const places = useSharePlaces();
  // A site's own Shell and a type server's own: one dot while it is shared, as before.
  const local = !boot.cloud && !boot.typeServer;
  const shared = local ? places.length > 0 : isShared(view, report, artifact);
  const [asking, setAsking] = useState<AskSpec | null>(null);
  const menus = useRef(new Set<string>());
  const menuEscapedAt = useRef(0);
  const askingRef = useRef<AskSpec | null>(null);
  askingRef.current = asking;

  const layers = useRef<Layers>({
    menu(id, isOpen, reason) {
      if (isOpen) menus.current.add(id);
      else menus.current.delete(id);
      if (!isOpen && reason === 'escape-key') menuEscapedAt.current = performance.now();
    },
    ask: (spec) => setAsking(spec),
  }).current;

  const standalone = useShell(state => state.boot?.typeServer);
  useEffect(() => {
    if (!open) {
      setAsking(null);
      setDetailsSaved(false);
      setDetailsLeft(false);
    }
  }, [open]);

  // This computer's own Shell: the artifact's shares on every site, read while open and polled every 4 s (uploads,
  // sync, guests who come and go). A daemon from before sites answers 404: the older pollers below take over.
  useEffect(() => {
    if (!open || !sharesOffered()) return;
    // Each site read afresh once (its own name, what it offers this account), then the shares; the polling does not.
    void refreshSitesOnce();
    const timer = setInterval(() => void refreshShares(), 4000);
    return () => {
      clearInterval(timer);
      sharingPanelClosed();
    };
  }, [open, missing]);

  // A site's own Shell, a type server's own and a daemon from before sites: this network's (or the site's) sharing,
  // loaded then polled (every 4 s; every 15 s on a site, whose event stream also brings its access changes at
  // once), unless the type cannot share.
  const pollMs = sharePollMs(boot);
  useEffect(() => {
    if (!open || (local && !missing)) return;
    if (standalone && !standalone.sharePath) return;
    void refreshShare();
    if (unsupported) return;
    const timer = setInterval(() => void refreshShare(), pollMs);
    return () => clearInterval(timer);
  }, [open, standalone, unsupported, local, missing, pollMs]);

  // A daemon from before sites: publishing and "Anyone with the link", as it read them.
  useEffect(() => {
    if (!open || !local || !missing) return;
    void refreshRemotes();
    void refreshWebShare().then(() => checkWebShare());
    const timer = setInterval(() => {
      void refreshRemotes();
      void refreshWebShare();
    }, 4000);
    return () => {
      clearInterval(timer);
      publishPanelClosed();
      webSharePanelClosed();
    };
  }, [open, local, missing]);

  // A v1 page's downloads, once it reports it has some (a page with `formats` lists them in its report).
  const v1Exports = !!report.exports && !report.formats?.length;
  useEffect(() => {
    if (open && v1Exports) void loadExports();
  }, [open, v1Exports]);
  const exportTab = standalone ? standalone.role === 'owner' && Boolean(report.formats?.length) : hasExportTab(report);

  /** Back from Edit details to the tabs (opened from the title menu, it closes the panel). */
  const leaveDetails = (saved: boolean): void => {
    if (useShell.getState().shareDetails === 'thumbnail') return store.closeShare();
    store.closeDetails();
    setDetailsSaved(saved);
    setDetailsLeft(true);
  };

  const onOpenChange = (next: boolean, details: BasePopover.Root.ChangeEventDetails): void => {
    if (next) return store.openShare('share');
    switch (details.reason) {
      case 'escape-key':
        // The top layer first: the confirm box, then a share's confirmation, then a menu (which closes itself), then the panel.
        if (askingRef.current) return setAsking(null);
        if (useShell.getState().sharing.confirm) return closeShareConfirm();
        if (useShell.getState().webShare.confirm.step === 'open') return closeWebShareConfirm();
        if (menus.current.size || performance.now() - menuEscapedAt.current < 250) return;
        if (useShell.getState().shareDetails === 'all') return leaveDetails(false);
        break;
      case 'outside-press': {
        const target = details.event.target;
        if (target instanceof Element && target.closest('[data-share-menu]')) return;
        break;
      }
      case 'focus-out':
        // Focus moves into the panel's menus (outside the popup); a press elsewhere closes it.
        return;
      default:
        break;
    }
    store.closeShare();
  };

  const placeName = (place: SharePlace): string => place.name || t('siteLocal');
  const tooltip = local
    ? [t('share'), places.length ? `${t(places.length === 1 ? 'sharedPlaceOne' : 'sharedPlaces', { count: places.length })}: ${places.map(placeName).join(', ')}` : ''].filter(Boolean).join(' · ')
    : [t('share'), shared ? t(view?.cloud ? 'sharedWithOthers' : 'sharedOnNetwork') : ''].filter(Boolean).join(' · ');

  return (
    <BasePopover.Root open={open} onOpenChange={onOpenChange}>
      <BasePopover.Trigger
        render={
          <Button
            size="lg"
            variant="ghost"
            title={tooltip}
            aria-label={t('share')}
            className="gap-1.5 px-2 font-normal data-[popup-open]:bg-hover"
            icon={<Share2 className="size-4" />}
          >
            <span className={boot.type === 'docs' ? undefined : 'max-sm:hidden'}>{t('share')}</span>
            {shared && local ? (
              <span
                data-share-dot=""
                data-share-count={places.length}
                aria-label={t(places.length === 1 ? 'sharedPlaceOne' : 'sharedPlaces', { count: places.length })}
                className="grid h-4 min-w-4 shrink-0 place-items-center rounded-full bg-success px-1 text-[10px] font-semibold leading-none text-white max-sm:absolute max-sm:right-0.5 max-sm:top-0.5"
              >
                {places.length}
              </span>
            ) : shared ? (
              <span aria-hidden data-share-dot="" className="size-1.5 shrink-0 rounded-full bg-success max-sm:absolute max-sm:right-1 max-sm:top-1" />
            ) : null}
          </Button>
        }
      />
      <BasePopover.Portal>
        {/* Always under its button: a Share tab taller than the room below scrolls inside the panel, rather than the
            panel moving beside the button over the page and back under it when the shorter Export tab is picked. */}
        <BasePopover.Positioner side="bottom" align="end" sideOffset={10} collisionPadding={12} collisionAvoidance={{ fallbackAxisSide: 'none' }} className="z-[1000]">
          <BasePopover.Popup
            data-share-pop=""
            aria-label={t('shareTitle')}
            className="relative flex max-h-[min(var(--available-height),calc(100vh-24px))] w-[min(460px,calc(100vw-24px))] origin-[var(--transform-origin)] flex-col rounded-2xl bg-surface text-[13px] text-fg shadow-popup outline-none transition-[opacity,transform] duration-100 data-[ending-style]:opacity-0 data-[starting-style]:scale-95 data-[starting-style]:opacity-0"
          >
            <BasePopover.Arrow className="size-3.5 rotate-45 rounded-tl-[3px] border-l border-t border-line bg-surface data-[side=bottom]:-top-[7px]" />
            <LayersContext.Provider value={layers}>
              <div className="min-h-0 overflow-auto overscroll-contain px-5 pb-5 pt-[18px]">
                {details && rights ? (
                  <DetailsEditor only={details} rights={rights} onClose={() => store.closeShare()} onDone={leaveDetails} />
                ) : (
                  <>
                    <div className="mb-1.5 flex items-center gap-3">
                      <h2 className="m-0 min-w-0 flex-1 truncate text-[17px] font-semibold tracking-[-0.01em]">{rights ? t('shareTitle') : title || t('shareTitle')}</h2>
                      <IconButton label={t('close')} icon={<X className="size-[18px]" />} size="lg" noTooltip onClick={() => store.closeShare()} />
                    </div>
                    {rights ? <DetailsCard saved={detailsSaved} focusEdit={detailsLeft} /> : null}
                    {exportTab ? (
                      <Segmented
                        aria-label={t('share')}
                        className="mt-2.5 h-8"
                        value={tab}
                        onChange={(next) => store.setShareTab(next)}
                        options={[
                          { value: 'share', label: t('share') },
                          { value: 'export', label: t('export') },
                        ]}
                      />
                    ) : null}
                    <ShareNotice />
                    {tab === 'export' && exportTab ? <ExportTab /> : <ShareTab />}
                    {error ? (
                      <div role="alert" className="mt-3 text-xs text-danger">
                        {error}
                      </div>
                    ) : null}
                  </>
                )}
              </div>
              {asking ? (
                <AskBox
                  spec={asking}
                  onDone={(yes) => {
                    setAsking(null);
                    if (yes === 'alt') asking.alt?.run();
                    else if (yes) asking.run();
                  }}
                />
              ) : null}
            </LayersContext.Provider>
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  );
}
