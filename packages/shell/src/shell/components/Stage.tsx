/**
 * What fills the Shell under its bar: the artifact page in its frame, the
 * empty state (hand the artifact to an agent), or the problem state.
 */

import { SHELL_FRAME_NAME, builtinStartOf } from '@openartifactsai/protocol';
import { Copy, FilePlus, LoaderCircle, MessageSquare, Play, RotateCw, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, cn } from '@openartifactsai/ui';
import { copyText } from '../../lib/format.ts';
import { t } from '../../lib/i18n.ts';
import { attachFrame, embedded, frameLoaded } from '../bridge.ts';
import { ask, checkWritten, frameShown, markPhase, newSession, retryBoot, startBlank } from '../actions.ts';
import { useAgentName, useCloud, useMayAsk, useRole } from '../hooks.ts';
import { COVER_FADE_MS, addressWithoutThread, pageAddress, pageOriginOf, withBrief } from '../model.ts';
import { alignSpin } from '../preboot.ts';
import { pageBehindDialog } from '../page-inert.ts';
import { snapshotOf } from '../snapshot.ts';
import { useBoot, useShell } from '../store.ts';
import { HandOverPicker, IdleApps, offersHandOver, useHandOverChoices } from './HandOver.tsx';

/**
 * The page is on its way: the spinner of the page's skeleton (`index.html`), on the same clock, so one spinner turns
 * from the first paint until the page shows.
 */
export function PageLoading({ hiding = false }: { hiding?: boolean }) {
  return (
    <div
      role="status"
      data-shell-loading={hiding ? undefined : ''}
      aria-label={t('loading')}
      aria-hidden={hiding || undefined}
      className={cn(
        'absolute inset-0 flex items-center justify-center bg-canvas transition-opacity motion-reduce:transition-none',
        hiding && 'pointer-events-none opacity-0',
      )}
      style={{ transitionDuration: `${COVER_FADE_MS}ms` }}
    >
      <LoaderCircle ref={alignSpin} className="size-6 animate-spin text-fg-subtle motion-reduce:animate-none" />
    </div>
  );
}

const reducedMotion = (): boolean => {
  try {
    return matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
};

/**
 * The artifact page, in the frame named `open-artifacts-shell` with `open_artifacts_shell` and `open_artifacts_id` on its
 * address. The frame loads at once under a cover that fades when the page is ready.
 */
export function PageFrame() {
  const boot = useBoot();
  const ready = useShell((state) => state.pageReady);
  // A dialog of the Shell's own over the page: the page cannot take the focus from it.
  const behind = useShell(pageBehindDialog);
  const [covered, setCovered] = useState(true);
  // Computed once: the `comment` thread moves from the Shell's address to the page's.
  const src = useMemo(() => pageAddress(boot, location.href, embedded), [boot]);
  useEffect(() => {
    const rest = addressWithoutThread(location.href);
    if (rest) history.replaceState(history.state, '', rest);
  }, []);
  useEffect(() => {
    if (!ready) {
      setCovered(true);
      return;
    }
    frameShown();
    const timer = setTimeout(() => setCovered(false), reducedMotion() ? 0 : COVER_FADE_MS);
    return () => clearTimeout(timer);
  }, [ready]);
  const origin = pageOriginOf(boot.page, location.href);
  const ref = useCallback((element: HTMLIFrameElement | null): void => {
    attachFrame(element, origin);
    if (element) markPhase('oa:frame-src');
  }, [origin]);
  const onLoad = (): void => {
    frameLoaded();
    markPhase('oa:frame-load');
  };
  if (!src) return null;
  return (
    <>
      <iframe
        ref={ref}
        name={SHELL_FRAME_NAME}
        src={src}
        title={boot.title}
        allow="clipboard-read; clipboard-write; fullscreen; translator; language-detector"
        // A restricted static type's page (installed, or a project not trusted yet): no popups, no top navigation.
        sandbox={boot.pageKind === 'static' && boot.sandbox ? boot.sandbox : undefined}
        onLoad={onLoad}
        inert={!ready || behind}
        className="absolute inset-0 size-full border-0 bg-surface"
      />
      {(!ready || covered) && <PageLoading hiding={ready} />}
      {!ready && <SlowNotice />}
    </>
  );
}

/** Over the cover of a frame that is taking long: it keeps loading, and Try again starts over only if asked. */
function SlowNotice() {
  const slow = useShell((state) => state.frameSlow);
  if (!slow) return null;
  return (
    <div role="status" className="absolute inset-x-0 bottom-6 z-10 mx-auto flex w-fit max-w-[90%] flex-wrap items-center gap-3 rounded-lg border border-line bg-surface-2 px-4 py-2 text-xs text-fg shadow-lg">
      <span>{t('frameSlow')}</span>
      <Button size="lg" icon={<RotateCw className="size-3.5" />} onClick={() => void retryBoot()}>
        {t('tryAgain')}
      </Button>
    </div>
  );
}

/** How often an empty artifact that has its session looks for its first file, ms. */
const WRITTEN_POLL_MS = 2000;

/** The empty artifact's prompt, to copy by hand, under `label`. */
function PromptToCopy({ label, prompt, onCopied }: { label: string; prompt: string; onCopied(): void }) {
  return (
    <>
      <p className="mb-1.5 mt-5 text-xs text-fg-muted">{label}</p>
      <textarea
        readOnly
        data-testid="empty-artifact-prompt"
        value={prompt}
        aria-label={t('emptyPrompt')}
        className="block min-h-24 w-full resize-y rounded-lg border border-line bg-surface-2 px-3 py-2.5 font-mono text-xs leading-relaxed text-fg outline-none focus:border-accent"
      />
      <div className="mt-2.5 flex flex-wrap gap-2">
        <Button
          size="lg"
          icon={<Copy className="size-3.5" />}
          onClick={async () => {
            await copyText(prompt);
            onCopied();
          }}
        >
          {t('copy')}
        </Button>
      </div>
    </>
  );
}

/**
 * Made but not written yet. The person says what it should be and hands it to an agent here: a session online now or
 * an app that starts one (`HandOver.tsx`: it gets the request and the take-over prompt), a new session through the
 * host, or by copying the prompt. Once a session has it, the page says so and shows the artifact as soon as its first
 * file is written. A type people start by hand (`BUILTIN_START.blank`) can also be started blank, in its editor.
 */
export function EmptyArtifact() {
  const boot = useBoot();
  const agent = useAgentName();
  // A cloud host has no folder to name and no session to start here.
  const cloud = !!useCloud();
  const role = useRole();
  const hostSessions = useShell((state) => !!state.host?.caps.sessions) && !cloud;
  const blank = !cloud && !boot.read_only && builtinStartOf(boot.type) === 'blank';
  // The library's record once it is read (it follows a hand-over), the boot's until then.
  const owner = useShell((state) => (state.artifact ? state.artifact.owner : state.boot?.owner) ?? null);
  const ownerLive = useShell((state) => (state.artifact?.owner ? !!(state.artifact.owner.live || state.artifact.owner.wakes || state.artifact.owner.working) : true));
  const harness = useShell((state) => state.artifact?.owner?.harnessTitle) ?? owner?.harness ?? '';
  // Handing over is the owner's, on this computer.
  const choices = useHandOverChoices(!cloud && !owner && role === 'owner');
  const [status, setStatus] = useState('');
  const [starting, setStarting] = useState(false);
  // What the person says it should be goes before the hand-over prompt, so the agent has something to build.
  const [brief, setBrief] = useState('');
  const prompt = withBrief(brief, boot.prompt ?? '');
  // A session has it: its first file may land at any moment, and the page then takes this state's place.
  useEffect(() => {
    if (!owner || cloud) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void checkWritten();
    }, WRITTEN_POLL_MS);
    return () => clearInterval(timer);
  }, [owner, cloud]);
  const startBlankButton = blank ? (
    <Button
      size="lg"
      data-testid="start-blank"
      icon={<FilePlus className="size-3.5" />}
      disabled={starting}
      onClick={async () => {
        setStarting(true);
        setStatus(t('startingBlank'));
        const failure = await startBlank();
        setStarting(false);
        setStatus(failure ?? '');
      }}
    >
      {t('startBlank')}
    </Button>
  ) : null;
  const said = (
    <p role="status" className="mt-2 text-xs text-fg-muted">
      {status}
    </p>
  );
  if (owner) {
    return (
      <div data-testid="empty-artifact" data-owned="" className="max-w-2xl px-8 py-10">
        <h2 className="mb-2 mt-0 text-base font-semibold">{t('emptyOwnedTitle', { agent })}</h2>
        <p className="mb-0 mt-0 text-fg-muted">{t(ownerLive ? 'emptyOwnedBody' : 'emptyOwnedOffline', { agent, harness })}</p>
        <PromptToCopy label={t('emptyOtherSession')} prompt={prompt} onCopied={() => setStatus(t('promptCopied'))} />
        {startBlankButton ? <div className="mt-2.5 flex flex-wrap gap-2">{startBlankButton}</div> : null}
        {blank ? <p className="mb-0 mt-2 text-xs text-fg-muted">{t('emptyOrBlank')}</p> : null}
        {said}
      </div>
    );
  }
  const offered = offersHandOver(choices);
  return (
    <div data-testid="empty-artifact" className="max-w-2xl px-8 py-10">
      <h2 className="mb-2 mt-0 text-base font-semibold">{t('emptyTitle')}</h2>
      <p className="mb-3 mt-0 text-fg-muted">{cloud ? t('emptyBodyCloud', { type: boot.typeTitle }) : t('emptyBody', { type: boot.typeTitle, root: boot.root })}</p>
      <label htmlFor="empty-artifact-brief" className="mb-1.5 block text-sm font-medium">
        {t('emptyBrief')}
      </label>
      <textarea
        id="empty-artifact-brief"
        data-testid="empty-artifact-brief"
        autoFocus
        value={brief}
        onChange={(event) => setBrief(event.target.value)}
        placeholder={t('emptyBriefPlaceholder')}
        className="mb-3 block min-h-20 w-full resize-y rounded-lg border border-line bg-surface px-3 py-2.5 text-sm leading-relaxed text-fg outline-none placeholder:text-fg-muted focus:border-accent"
      />
      {offered ? (
        <>
          <p className="mb-1.5 mt-0 text-sm font-medium">{t('assignTo')}</p>
          <HandOverPicker choices={choices} testid="empty-hand-over" size="lg" request={() => ({ text: prompt, shown: brief.trim() || t('emptyHandOverShown') })} />
        </>
      ) : choices ? (
        <p data-testid="empty-no-session" className="mb-0 mt-0 text-xs text-fg-muted">
          {t(hostSessions ? 'emptyNoSessionsHost' : 'emptyNoSessions')}
        </p>
      ) : null}
      <IdleApps choices={choices} />
      {hostSessions || startBlankButton ? (
        <div className="mt-2.5 flex flex-wrap gap-2">
          {hostSessions ? (
            <Button
              size="lg"
              variant={offered ? 'secondary' : 'primary'}
              icon={<Play className="size-3.5" />}
              onClick={() => {
                newSession(prompt);
                setStatus(t('sentToSession'));
              }}
            >
              {t('startSession', { agent })}
            </Button>
          ) : null}
          {startBlankButton}
        </div>
      ) : null}
      {blank ? <p className="mb-0 mt-2 text-xs text-fg-muted">{t('emptyOrBlank')}</p> : null}
      <PromptToCopy label={t(cloud ? 'emptyPasteCloud' : 'emptyOrPaste')} prompt={prompt} onCopied={() => setStatus(t('promptCopied'))} />
      {said}
    </div>
  );
}

/** The page cannot open: why, where its folder is, and a way to ask the agent to look. */
export function ProblemState() {
  const boot = useBoot();
  const agent = useAgentName();
  const status = useShell((state) => state.askStatus);
  const canRetry = useShell((state) => state.canRetry);
  const cloud = !!useCloud();
  // A snapshot view has no agent and no folder to name; only a cloud host hides Ask by role (elsewhere it shows as it always did).
  const snapshot = !!snapshotOf(boot);
  const askable = (useMayAsk() || !cloud) && !snapshot;
  const problem = boot.problem || t('noPage');
  return (
    <div className="max-w-2xl px-8 py-10">
      <h2 className="mb-2 mt-0 flex items-center gap-2 text-base font-semibold">
        <TriangleAlert className="size-4 text-warning" />
        {t('problemTitle')}
      </h2>
      <pre className="whitespace-pre-wrap break-words font-mono text-xs text-fg-muted">{problem}</pre>
      {cloud || snapshot ? null : <p className="text-xs text-fg-muted">{t('folder', { root: boot.root })}</p>}
      <div className="flex flex-wrap gap-2">
        {canRetry ? (
          <Button size="lg" variant="primary" icon={<RotateCw className="size-3.5" />} onClick={() => void retryBoot()}>
            {t('tryAgain')}
          </Button>
        ) : null}
        {askable ? (
          <Button size="lg" icon={<MessageSquare className="size-3.5" />} onClick={() => void ask(t('problemAsk', { problem }), agent)}>
            {t('askToLook', { agent })}
          </Button>
        ) : null}
      </div>
      <p role="status" className="mt-2 text-xs text-fg-muted">
        {status}
      </p>
    </div>
  );
}

/** A newer type release wrote the artifact: the page is view-only here, and how to update. */
function ReadOnlyNotice() {
  const boot = useBoot();
  const unknown = '?';
  return (
    <p role="status" className="m-0 flex shrink-0 items-center gap-2 border-b border-line bg-surface-2 px-4 py-2 text-xs text-fg-muted">
      <TriangleAlert className="size-3.5 shrink-0 text-warning" />
      {t('readOnlyNewer', { type: boot.typeTitle, release: boot.type_release ?? unknown, version: boot.type_version ?? unknown })}
    </p>
  );
}

/** The page (or the spinner while it is being opened), or the empty or problem state. */
export function Stage() {
  const boot = useBoot();
  const gen = useShell((state) => state.bootGen);
  const content = boot.pending ? (
    <PageLoading />
  ) : boot.empty ? (
    <EmptyArtifact />
  ) : boot.problem || !boot.page ? (
    <ProblemState />
  ) : (
    <PageFrame key={gen} />
  );
  if (boot.read_only && !boot.pending) {
    return (
      <main className="relative flex min-w-0 flex-1 flex-col">
        <ReadOnlyNotice />
        <div className="relative min-h-0 flex-1 overflow-auto">{content}</div>
      </main>
    );
  }
  return <main className="relative min-w-0 flex-1 overflow-auto">{content}</main>;
}
