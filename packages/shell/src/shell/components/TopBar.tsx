/**
 * The Shell's bar: the title menu, the working indicator and the page's save
 * state on the left; who else is here, History, Share, Translate (when the page
 * can be translated; hidden for now), comments, Dev (the owner's, when the page has
 * a Dev panel), Chat and Close on the right. A snapshot view (`boot.snapshot`) shows the home
 * link, the title (which opens the snapshot's menu) and the read-only mark on
 * the left, and the embedding page's main action on the right.
 */

import { AppWindow, PanelLeft, CloudAlert, History, LoaderCircle, Lock, MessageSquare, RotateCw, SquareTerminal, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button, IconButton, cn } from '@openartifactsai/ui';
import { StatusDot } from '../../components/OwnerBadge.tsx';
import { t } from '../../lib/i18n.ts';
import { DEV_BUTTON, command, runAction, showDev } from '../bridge.ts';
import { closeShell, openSession, showAsk } from '../actions.ts';
import { Account } from '../../components/Account.tsx';
import { SiteBrand } from '../../components/SiteBrand.tsx';
import { barSlots } from '../bar.ts';
import { useAgentName, useCanOpenSession, useCloud, useOwner, useOwnerState, useTitle, useWorking } from '../hooks.ts';
import { SAVING_SHOWN_AFTER_MS, saveIndicator } from '../model.ts';
import { useBoot, useShell } from '../store.ts';
import { Peers } from './Peers.tsx';
import { SharePanel } from './SharePanel.tsx';
import { CommentsButton } from './CommentsButton.tsx';
import { TitleMenu } from './TitleMenu.tsx';
import { TranslateButton } from './TranslateButton.tsx';
import { AiBadge } from './AiBadge.tsx';
import { SnapshotBrand, SnapshotMain, SnapshotReadOnly, SnapshotTitleMenu } from './SnapshotBar.tsx';
import { useSnapshot } from '../snapshot.ts';

/** "<Agent> is working…" while the owner session runs. */
function Working() {
  const agent = useAgentName();
  if (!useWorking()) return null;
  return (
    <span role="status" className="inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap text-xs text-fg-muted">
      <LoaderCircle className="size-3.5 shrink-0 animate-spin text-accent motion-reduce:animate-none" />
      <span className="truncate max-sm:hidden">{t('working', { agent })}</span>
    </span>
  );
}

/** `active` has held for `ms` (false again as soon as it stops). */
function useLasting(active: boolean, ms: number): boolean {
  const [lasting, setLasting] = useState(false);
  useEffect(() => {
    if (!active) {
      setLasting(false);
      return;
    }
    const timer = setTimeout(() => setLasting(true), ms);
    return () => clearTimeout(timer);
  }, [active, ms]);
  return active && lasting;
}

/** The page's save state (the header indicator): Saving…, a retry after a failed save, Read-only. */
function SaveState() {
  const indicated = useShell(s => s.boot?.type === 'docs' && s.report.saved === 'reconnecting' ? 'reconnecting' : saveIndicator(s.report));
  // Saving… only once a save lasts, so the bar does not flicker on every edit.
  const lasting = useLasting(indicated === 'saving', SAVING_SHOWN_AFTER_MS);
  const state = indicated === 'saving' && !lasting ? 'none' : indicated;
  const quiet = 'inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap text-xs text-fg-muted';
  switch (state) {
    case 'saving':
    case 'reconnecting':
      return (
        <span role="status" data-shell-save-state={state} className={quiet}>
          <LoaderCircle className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" />
          <span className="max-sm:hidden">{t(state)}</span>
        </span>
      );
    case 'unsaved':
      return (
        <span role="status" data-shell-save-state="unsaved" title={t('notSavedTitle')} className={cn(quiet, 'text-danger')}>
          <CloudAlert className="size-3.5 shrink-0" />
          <span className="max-sm:hidden">{t('notSaved')}</span>
        </span>
      );
    case 'retry':
      return (
        <Button data-shell-save-state="unsaved" size="sm" variant="ghost" tone="danger" title={t('notSavedTitle')} icon={<RotateCw className="size-3.5" />} onClick={() => runAction('save_now')}>
          <span className="max-sm:hidden">{t('saveRetry')}</span>
        </Button>
      );
    case 'readonly':
      return (
        <span title={t('readOnlyTitle')} className="inline-flex shrink-0 items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-fg-muted">
          <Lock className="size-3" />
          {t('readOnly')}
        </span>
      );
    default:
      return null;
  }
}

/** Version history (`report.history`): the page opens its own panel. */
function HistoryButton() {
  const history = useShell(s => s.report.history ?? (!s.pageReady && s.rememberedChrome.history));
  const enabled = useShell(s => s.pageReady && !!s.report.history);
  if (!history) return null;
  return <IconButton label={t('versionHistory')} icon={<History className="size-4" />} size="lg" disabled={!enabled} onClick={() => command({ cmd: 'history' })} />;
}


/** Chat: shows the owner session in the host when it can, else toggles the ask pane. Its name says who with. */
function AskButton() {
  const agent = useAgentName();
  const open = useShell((state) => state.askOpen);
  const canOpen = useCanOpenSession();
  const owner = useOwner();
  const status = useOwnerState();
  const title = canOpen && owner ? t('openHarnessSession', { harness: owner.harnessTitle ?? owner.harness }) : open ? t('hideAsk') : t('messageAgent', { agent });
  return (
    <Button
      size="lg"
      variant="ghost"
      title={title}
      aria-label={t('messageAgent', { agent })}
      aria-expanded={open}
      className={cn(open && 'bg-hover')}
      icon={
        <span className="relative">
          <MessageSquare className="size-4" />
          <StatusDot state={status} className="absolute -right-0.5 -top-0.5 size-1.5" />
        </span>
      }
      onClick={() => (canOpen && !open ? openSession() : showAsk(!open))}
    >
      <span className="max-sm:hidden">{t('ask')}</span>
    </Button>
  );
}

/**
 * Dev: opens and closes the page's Dev panel (the owner's open questions, and how much waits for them). Drawn only while the page reports the panel
 * for this viewer (`report.dev`, which its server decides): the button places the panel, it gives no access to it.
 * Enter and Space press it; Esc on it closes an open panel. The panel takes the focus when it opens and gives it back
 * here when it closes (bridge.ts, `dev_refocus`). While the panel is in a browser window of its own the button says so, with
 * another icon and its tooltip, and brings that window to the front.
 */
function DevButton() {
  const dev = useShell(s => (s.pageReady ? s.report.dev : undefined));
  if (!dev) return null;
  const open = dev.open;
  return (
    <Button
      size="lg"
      variant="ghost"
      title={dev.window ? t('showDevWindow') : open ? t('hideDev') : dev.waiting ? t('showDevWaiting', { count: dev.waiting }) : t('showDev')}
      aria-expanded={open}
      className={cn((open || dev.window) && 'bg-hover!')}
      icon={dev.window ? <AppWindow className="size-4" /> : <SquareTerminal className="size-4" />}
      onClick={(event) => showDev(!open, event.detail > 0)}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return;
        event.stopPropagation();
        showDev(false);
      }}
      {...{ [DEV_BUTTON]: '' }}
    >
      <span className="max-sm:hidden">{t('dev')}</span>
      {dev.waiting ? <span className="min-w-5 rounded-full bg-hover px-1.5 text-center text-xs tabular-nums text-fg-muted">{dev.waiting}</span> : null}
    </Button>
  );
}

/** The bar: its controls as {@link barSlots} gives them for the boot, the role and the host. */
export function TopBar() {
  const comments = useShell(s => s.report.comments ?? (s.pageReady ? undefined : s.rememberedChrome.comments));
  const commentsReady = useShell(s => s.pageReady && !!s.report.comments);
  const boot = useBoot();
  const title = useTitle();
  const hostToolbar = useShell((state) => !!state.host?.caps.toolbar);
  const settings = useShell((state) => state.share.view?.cloud?.settings);
  const cloud = useCloud();
  const snapshotRows = useSnapshot((state) => state.menu.length > 0);
  const bar = barSlots(boot, { hostToolbar, settings, snapshotRows });
  const docs = bar.short;
  return (
    <header aria-label={t('artifactOptions')} data-shell-snapshot={bar.snapshot ? '' : undefined} className={cn("flex shrink-0 items-center gap-2 border-b border-line bg-surface pl-2.5 pr-2 max-sm:gap-1 max-sm:px-1.5", docs ? 'h-10' : 'h-12')}>
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {bar.brand === 'site' && cloud?.site?.brand ? (
          <a href={`${cloud.appOrigin}/`} className="flex min-w-0 max-w-40 shrink-0 items-center rounded px-1 hover:bg-hover">
            <SiteBrand site={cloud.site} compact />
          </a>
        ) : null}
        {bar.brand === 'snapshot' ? <SnapshotBrand /> : null}
        {docs && <button aria-label={t('documentTabs')} className="hidden size-7 shrink-0 items-center justify-center [@media(max-width:480px)_and_(pointer:coarse)]:inline-flex"
          onClick={() => runAction('open_page_list')}><PanelLeft className="size-4" /></button>}
        {bar.title === 'snapshot-menu' ? <SnapshotTitleMenu title={title ?? ''} />
          : bar.title === 'text' ? <span {...(bar.snapshot && { title, 'data-shell-title': '' })} className={cn('truncate font-medium', bar.snapshot && 'min-w-0 px-2')}>{title}</span>
          : <TitleMenu />}
        {bar.working ? <Working /> : null}
        {bar.saveState ? <SaveState /> : null}
        {bar.readOnlyMark ? <SnapshotReadOnly /> : null}
        {bar.aiBadge ? <AiBadge /> : null}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {bar.peers ? <Peers /> : null}
        <TranslateButton />
        {bar.history && !docs ? <HistoryButton /> : null}
        {bar.share ? <SharePanel /> : null}
        {bar.history && docs ? <HistoryButton /> : null}
        {bar.comments ? <CommentsButton comments={comments} command={command} disabled={!commentsReady} readOnly={bar.comments === 'read'} /> : null}
        {bar.dev ? <DevButton /> : null}
        {bar.ask ? <AskButton /> : null}
        {bar.account && cloud ? <Account cloud={cloud} /> : null}
        {bar.snapshot ? <SnapshotMain /> : null}
        {bar.close ? <IconButton label={t('close')} icon={<X className="size-4" />} size="lg" onClick={closeShell} /> : null}
      </div>
    </header>
  );
}
