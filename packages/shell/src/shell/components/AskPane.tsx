/**
 * The "Ask agent" pane beside the page: the owner session's state, what was
 * sent from here, and a box whose messages go to that session
 * (`artifacts.ask`). It has the shape of the page's Dev panel, which stands in the same place: both take it from
 * packages/ui panel.css (`.chat-*` here).
 *
 * On a cloud host no session owns the artifact: the pane says what the host says of the owner's agent (a linked
 * computer connected or away, an MCP client used lately, or none), and, once sent, whether it has the request now.
 *
 * On this computer, an artifact no session owns (made on the home page, a folder opened) has nobody to send to yet, so
 * the message box hands it over instead: under it is the picker of who gets it (`HandOver.tsx`), the sessions online
 * (the one picked gets the artifact, what is in the box and what was sent before, `artifacts.assign`) and the apps that
 * start a new session for it (`artifacts.start`), and its Hand over button takes the place of Send. With nobody to
 * pick, what is sent waits, and the pane offers the prompt that has a session take it over. An empty artifact is
 * handed over the same way here as on its own page (`Stage.tsx`), with what it should be; the pane opens by itself
 * beside that page (`askOpensByItself`).
 *
 * Once a session owns it, the same picker sits beside Send whenever there is someone else to pick: it starts on the
 * owner's session ("current session"), and picking another (a session online, a new one, one used lately) moves the
 * artifact there with what is in the box (`move`). So a request is never stuck with a session that is gone.
 */

import { ArrowUp, AtSign, Check, Clock, Copy, CornerUpLeft, ImagePlus, MoreHorizontal, Link2, Pencil, Pin, PinOff, Plus, SmilePlus, Trash2, Users, X } from 'lucide-react';
import { Fragment, lazy, Suspense, useEffect, useId, useRef, useState, type HTMLAttributes, type ReactNode } from 'react';
import { useStore } from 'zustand';
import { MAX_ASK_BYTES, utf8Bytes } from '@openartifactsai/protocol';
import { Button, IconButton, Menu, MenuItem, cn, isComposingKey } from '@openartifactsai/ui';
import { StatusDot } from '../../components/OwnerBadge.tsx';
import { ago, copyText } from '../../lib/format.ts';
import { cloudAskLine } from '../../lib/cloud.ts';
import { t, type MessageKey } from '../../lib/i18n.ts';
import { ask, showAsk } from '../actions.ts';
import { clearDraft, leaveDraft, moveDraft, requestKey, takeDraft } from '../ask-draft.ts';
import { DirectedChatError, applyChatMention, chatRequest, chatTimeline, clockTime, continuesRun, dayKey, dayLabel, defaultAlias, directedRoute, excerpt, holdsDirectedDrafts, mentionPrefix, nextMentionFocus, receiptLine, showsDirectedChat, unreceivedIds, type ChatMessage, type ChatPerson, type ChatRoster } from '../directed-chat.ts';
import { QUICK_REACTIONS, oneEmoji, chatMessageLink, linkedChatMessage, pinnedMessages, reactionNames, replyPreview } from '../directed-chat.ts';
import { CHAT_IMAGES_PER_MESSAGE, chatImageSource, uploadChatImage, type ChatImage } from '../chat-image.ts';
import { openExternal } from '../bridge.ts';
import { useAgentName, useCloudAgent, useOwner, useOwnerState, useRole } from '../hooks.ts';
import { PEER_COLORS, inkOnColor, peerColorOf, peerInitials, takeOverText, withBrief, type Delivery, type HandOverChoices, type SentMessage } from '../model.ts';
import { useBoot, useShell } from '../store.ts';
import { ChatEdge, useChatWidth } from './ChatEdge.tsx';
import { HandOverPicker, IdleApps, offersHandOver, useHandOverChoices } from './HandOver.tsx';

type RosterOptions = {
  enabled: boolean;
  members: Array<ChatPerson & { wake?: string | false }>;
  /** The routes by which the site can wake agents: only with one is the choice shown. */
  wake_routes?: string[];
  candidates: Array<{ ref: string; label: string; created_at: string }>;
};

const ChatEmojiPicker = lazy(() => import('./ChatEmojiPicker.tsx'));

const ALIAS = /^[a-z][a-z0-9_-]{0,31}$/i;
const FIELD = 'mt-1 block h-7 w-full min-w-0 rounded-control border border-line bg-surface px-2 text-xs text-fg outline-none focus:border-accent';

/**
 * Who takes part in the artifact's directed chat, under the pane's head: the agents already in it (each can be taken
 * out) and the owner's other connections, to add. Before the chat is on, the one field that turns it on.
 */
function ChatParticipants({ artifactId, ownName, onChanged }: { artifactId: string; ownName: string; onChanged: () => void }) {
  const [options, setOptions] = useState<RosterOptions | null>(null);
  const [alias, setAlias] = useState('');
  const [aliasEdited, setAliasEdited] = useState(false);
  const [names, setNames] = useState<Record<string, string>>({});
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  /** Reads the roster; with nothing typed, proposes a name: the owner's own before the chat is on, else the only connection's. */
  async function load(): Promise<void> {
    const next = await chatRequest<RosterOptions>(artifactId, 'roster_options');
    setOptions(next);
    setAliasEdited(false);
    setAlias(next.enabled ? '' : defaultAlias(ownName));
  }
  useEffect(() => {
    void load().catch(() => setStatus('Não foi possível carregar os participantes.'));
  }, [artifactId]);
  async function change(action: string, payload: Record<string, unknown>, done: string) {
    if (busy) return;
    setBusy(true); setStatus('');
    try {
      await chatRequest(artifactId, action, payload);
      await load();
      onChanged();
      setStatus(done);
    } catch { setStatus('Não foi possível atualizar. Confira a conexão e use um nome ainda não reservado.'); }
    finally { setBusy(false); }
  }
  const valid = ALIAS.test(alias);
  return <section aria-label="Participantes do chat" className="shrink-0 border-b border-line bg-surface-2 px-3.5 py-3 text-xs motion-safe:animate-[oa-rise_160ms_ease-out]">
    {options && !options.enabled ? <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); if (valid) void change('enable_chat', { connection: '', alias }, 'Menções ativadas.'); }}>
      <p className="m-0 text-fg-muted">Ative as menções para conversar aqui com os seus agentes. Cada um lê e responde só às mensagens que receber neste artefato.</p>
      <label className="block font-medium">Seu nome nas menções
        <input className={FIELD} value={alias} maxLength={32} onChange={(e) => { setAliasEdited(true); setAlias(e.target.value); }} />
      </label>
      <Button type="submit" size="md" variant="primary" disabled={busy || !valid}>Ativar menções neste artefato</Button>
    </form> : null}
    {options?.enabled ? <div className="space-y-3">
      <div>
        <p className="mb-1 mt-0 font-medium">Nesta conversa</p>
        {options.members.length ? <ul className="m-0 list-none p-0">
          {options.members.map((p, i) => <li key={p.id} className="flex h-9 items-center gap-2.5">
            <ChatAvatar at={i + 1} name={p.alias} agent={!p.person} />
            <span className="min-w-0 flex-1 truncate"><span className="font-medium text-fg">{p.label || p.alias}</span> <span className="text-fg-muted">@{p.alias}</span></span>
            {options.wake_routes?.length && !p.person ? <select aria-label={'Avisar @' + p.alias + ' na hora'} title="Avisar na hora" disabled={busy} value={p.wake || ''}
              className="h-7 max-w-28 shrink-0 rounded-control border border-line bg-surface px-1 text-xs text-fg outline-none focus:border-accent"
              onChange={(e) => void change('set_wake', { member_id: p.id, wake: e.target.value || false }, e.target.value ? '@' + p.alias + ' será avisado na hora.' : '@' + p.alias + ' não será avisado na hora.')}>
              <option value="">Não avisar</option>
              {options.wake_routes.map((route) => <option key={route} value={route}>{route === 'webhook' ? 'Pelo app conectado' : 'Pela tarefa do Claude na nuvem'}</option>)}
            </select> : null}
            <IconButton size="sm" label={'Remover @' + p.alias} icon={<X className="size-3.5" />} disabled={busy}
              onClick={() => void change('disable_member', { member_id: p.id }, '@' + p.alias + ' saiu da conversa.')} />
          </li>)}
        </ul> : <p className="m-0 text-fg-muted">Nenhum agente participa ainda.</p>}
      </div>
      <div>
        <p className="mb-1 mt-0 font-medium">Adicionar agente</p>
        {options.candidates.length ? <ul className="m-0 list-none p-0">
          {options.candidates.map((c, i) => {
            const name = names[c.ref] ?? defaultAlias(c.label);
            const ok = ALIAS.test(name);
            return <li key={c.ref} className="flex h-9 items-center gap-2.5" title={c.label + ' · conectado em ' + new Date(c.created_at).toLocaleString('pt-BR')}>
              <ChatAvatar at={options.members.length + i + 1} name={name || c.label} agent />
              <span className="min-w-0 flex-1 truncate text-fg">{c.label}</span>
              <span className="text-fg-muted">@</span>
              <input className="h-7 w-24 rounded-control border border-line bg-surface px-1.5 text-xs text-fg outline-none focus:border-accent" value={name} maxLength={32}
                aria-label={'Nome de ' + c.label + ' na conversa'} aria-invalid={!ok || undefined} onChange={(e) => setNames((prev) => ({ ...prev, [c.ref]: e.target.value }))} />
              <Button size="sm" disabled={busy || !ok} aria-label={'Adicionar ' + c.label} onClick={() => void change('enroll_member', { connection: c.ref, alias: name }, '@' + name + ' entrou na conversa.')}>Adicionar</Button>
            </li>;
          })}
        </ul> : <p className="m-0 text-fg-muted">Todos os agentes ligados à sua conta já estão aqui. Para trazer outro, conecte o app dele a este artefato.</p>}
      </div>
    </div> : null}
    <span role="status" className="block text-fg-muted not-empty:mt-2">{options || status ? status : 'Carregando…'}</span>
  </section>;
}

const DELIVERY: Record<Delivery, MessageKey> = { delivered: 'viaDelivered', drafted: 'viaDrafted', inbox: 'viaInbox', failed: 'viaFailed' };

/** A participant's mark in the conversation: the initials on the colour the app gives that key everywhere. */
/**
 * A long press on a touch screen, where nothing hovers: the same menu a right-click opens. Moving the finger (a
 * scroll) or lifting it early calls it off.
 */
const press: { timer?: ReturnType<typeof setTimeout>; x: number; y: number; opened: boolean } = { x: 0, y: 0, opened: false };
function endPress(): void { clearTimeout(press.timer); delete press.timer; }
function longPress(open: (x: number, y: number) => void): Pick<HTMLAttributes<HTMLElement>, 'onTouchStart' | 'onTouchMove' | 'onTouchEnd' | 'onTouchCancel'> {
  return {
    onTouchStart: (event) => {
      endPress(); press.opened = false;
      const touch = event.touches[0];
      if (!touch || event.touches.length > 1 || (event.target as HTMLElement).closest('button, a, input')) return;
      press.x = touch.clientX; press.y = touch.clientY;
      press.timer = setTimeout(() => { delete press.timer; press.opened = true; open(press.x, press.y); }, 450);
    },
    onTouchMove: (event) => {
      const touch = event.touches[0];
      if (!touch || Math.abs(touch.clientX - press.x) > 8 || Math.abs(touch.clientY - press.y) > 8) endPress();
    },
    // Lifting the finger after the menu opened must not count as a tap outside it.
    onTouchEnd: (event) => { endPress(); if (press.opened && event.cancelable) event.preventDefault(); press.opened = false; },
    onTouchCancel: endPress,
  };
}

function ChatAvatar({ at, name, small, faded, agent }: { at: number; name: string; small?: boolean; faded?: boolean; agent?: boolean }) {
  // By place in the list, so two participants never share a colour while the palette lasts.
  const color = at < 0 ? peerColorOf({ key: name }) : PEER_COLORS[at % PEER_COLORS.length]!;
  return (
    <span aria-hidden className={cn('inline-flex shrink-0 select-none items-center justify-center font-semibold', agent ? (small ? 'rounded-[3px]' : 'rounded-md') : 'rounded-full', small ? 'size-3.5 text-[8px]' : 'size-6 text-[10px]', faded && 'opacity-35')}
      style={{ background: color, color: inkOnColor(color) }}>
      {small ? peerInitials(name).slice(0, 1) : peerInitials(name)}
    </span>
  );
}

/** One image of a message: a thumbnail that opens the picture whole. */
function ChatPicture({ artifactId, image, onRemove }: { artifactId: string; image: ChatImage; onRemove?: () => void }) {
  const [source, setSource] = useState('');
  const [failed, setFailed] = useState(false);
  const whole = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    let live = true;
    chatImageSource(artifactId, image.id).then((next) => { if (live) setSource(next); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [artifactId, image.id]);
  const ratio = image.width && image.height ? image.width / image.height : 4 / 3;
  const small = !!onRemove;
  return (
    <span className="relative inline-block">
      <button type="button" disabled={!source} aria-label="Abrir imagem" onClick={() => whole.current?.showModal()}
        className={cn('block overflow-hidden rounded-lg border border-line bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent', small ? 'size-14' : 'max-w-full')}
        style={small ? undefined : { height: 132, aspectRatio: String(Math.min(2.2, Math.max(0.6, ratio))) }}>
        {source ? <img src={source} alt="" className="size-full object-cover motion-safe:animate-[oa-rise_180ms_ease-out]" />
          : <span className="grid size-full place-items-center text-[11px] text-fg-subtle">{failed ? 'Imagem indisponível' : ''}</span>}
      </button>
      {onRemove ? <IconButton size="sm" noTooltip label="Remover imagem" icon={<X className="size-3" />} onClick={onRemove}
        className="absolute -right-1.5 -top-1.5 size-5 rounded-full border border-line bg-surface shadow-sm" /> : null}
      <dialog ref={whole} aria-label="Imagem" onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close(); }}
        className="m-auto max-h-[92vh] max-w-[92vw] overflow-visible border-0 bg-transparent p-0 backdrop:bg-black/60">
        {source ? <img src={source} alt="" className="block max-h-[88vh] max-w-[92vw] rounded-lg" /> : null}
        <form method="dialog" className="absolute right-2 top-2"><Button type="submit" size="sm" variant="soft">Fechar</Button></form>
      </dialog>
    </span>
  );
}

function deliveryKey(message: SentMessage, cloud: boolean): MessageKey {
  if (cloud && message.delivery === 'inbox') return 'viaWaitingAgent';
  if (message.settled === 'done') return 'viaDone';
  if (message.settled === 'stopped') return 'viaStopped';
  return DELIVERY[message.delivery];
}

/** Inline markdown tokens (`code`, **bold**, `[label](https://…)`), rendered as React nodes (never HTML). */
function renderInline(line: string, artifactId: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g;
  let last = 0;
  let key = 0;
  for (const match of line.matchAll(pattern)) {
    const at = match.index ?? 0;
    if (at > last) nodes.push(line.slice(last, at));
    if (match[1] !== undefined) {
      nodes.push(
        <code key={key++} className="rounded bg-surface-2 px-1 py-0.5 font-mono text-[0.9231em]">
          {match[1]}
        </code>,
      );
    } else if (match[2] !== undefined) {
      nodes.push(
        <strong key={key++} className="font-semibold">
          {match[2]}
        </strong>,
      );
    } else if (match[3] !== undefined && match[4] !== undefined) {
      const label = match[3];
      const href = match[4];
      const selfLink = href.includes(`/a/${artifactId}`);
      nodes.push(
        selfLink ? (
          <strong key={key++} className="font-semibold">
            {label}
          </strong>
        ) : (
          <a
            key={key++}
            href={href}
            className="text-accent underline underline-offset-2 hover:opacity-80"
            onClick={(event) => {
              event.preventDefault();
              openExternal(href);
            }}
          >
            {label}
          </a>
        ),
      );
    }
    last = at + match[0].length;
  }
  if (last < line.length) nodes.push(line.slice(last));
  return nodes;
}

/** Safe, zero-HTML formatting for an agent's Ask-pane reply (paragraphs, bullet lists and inline spans). */
function AskReplyBody({ text, artifactId }: { text: string; artifactId: string }) {
  const lines = text.split('\n');
  const blocks: ReactNode[] = [];
  let bullets: string[] = [];
  let key = 0;
  const flushBullets = (): void => {
    if (!bullets.length) return;
    blocks.push(
      <ul key={key++} className="my-1 list-disc space-y-1 pl-4">
        {bullets.map((item, idx) => (
          <li key={idx}>{renderInline(item, artifactId)}</li>
        ))}
      </ul>,
    );
    bullets = [];
  };
  for (const raw of lines) {
    const bullet = /^\s*[-*]\s+(.+)$/.exec(raw);
    if (bullet) {
      bullets.push(bullet[1]!);
      continue;
    }
    flushBullets();
    if (!raw.trim()) {
      if (blocks.length) blocks.push(<div key={key++} className="h-1.5" />);
      continue;
    }
    blocks.push(
      <p key={key++} className="m-0">
        {renderInline(raw, artifactId)}
      </p>,
    );
  }
  flushBullets();
  return <div className="space-y-1 break-words">{blocks}</div>;
}

/** The pane's heading lines for the owner's state. `handsOver`: nobody owns it, and there is someone to hand it to. */
function useStateLines(agent: string, handsOver: boolean): { state: string; note: string } {
  const owner = useOwner();
  const status = useOwnerState();
  const cloudAgent = useCloudAgent();
  const role = useRole();
  const empty = useShell((state) => !!state.boot?.empty);
  if (cloudAgent && status !== 'working') {
    const said = cloudAskLine(cloudAgent, role === 'owner');
    return { state: t(said.key, said.vars), note: '' };
  }
  if (cloudAgent) return { state: t('working', { agent: cloudAgent.name }), note: '' };
  // Nobody to hand it to: an empty artifact's page has the prompt to paste into a session, and the pane says so.
  if (!owner) return { state: t('noOwner'), note: t(handsOver ? 'noOwnerNotePick' : empty ? 'noOwnerNoteEmpty' : 'noOwnerNote') };
  // The harness's display name when its profile gives one, else its id as it is.
  const harness = owner.harnessTitle ?? owner.harness;
  if (status === 'working') return { state: t('working', { agent }), note: t('ownerNote', { harness }) };
  if (owner.live || owner.wakes) return { state: t('agentIdle', { agent }), note: t('ownerNote', { harness }) };
  return { state: t('sessionOffline'), note: t('offlineNote', { agent, harness }) };
}

/** An artifact no session owns, with nobody to hand it to now: the prompt that has a session take it over. */
function TakeOverPrompt({ choices }: { choices: HandOverChoices }) {
  const boot = useBoot();
  const [status, setStatus] = useState('');
  const prompt = takeOverText(boot);
  return (
    <div data-testid="assign-none" className="mb-3.5">
      <p className="mb-1.5 mt-0 text-xs text-fg-muted">{t('noSessionsOnline')}</p>
      <textarea readOnly value={prompt} aria-label={t('copyTakeOver')} className="chat-field block min-h-20 w-full resize-y font-mono text-[11px] leading-relaxed" />
      <div className="mt-1.5 flex items-center gap-2">
        <Button
          size="md"
          icon={<Copy className="size-3.5" />}
          onClick={async () => {
            await copyText(prompt);
            setStatus(t('promptCopied'));
          }}
        >
          {t('copyTakeOver')}
        </Button>
        <span role="status" className="min-w-0 flex-1 text-xs text-fg-muted">
          {status}
        </span>
      </div>
      <IdleApps choices={choices} />
    </div>
  );
}

/** One message: whose it is, when, and where it stands, in small; then its words. */
function MessageCard({ said, children, ...rest }: { said: ReactNode; children: ReactNode; 'data-testid'?: string }) {
  return (
    <li className="chat-card" {...rest}>
      <p className="chat-kind">{said}</p>
      {children}
    </li>
  );
}

/** The ask pane. */
export function AskPane() {
  const agent = useAgentName();
  const sent = useShell((state) => state.sent);
  const status = useShell((state) => state.askStatus);
  const ownerStatus = useOwnerState();
  const cloudAgent = useCloudAgent();
  const owner = useOwner();
  const boot = useBoot();
  const role = useRole();
  // Picking who gets it is the owner's, on this computer. The session that has it now is not one to move it to.
  const local = !cloudAgent && !boot.cloud && role === 'owner';
  const assignable = local && !owner;
  const listed = useHandOverChoices(local);
  const ownerKey = owner?.session ? `${owner.harness}:${owner.session}` : null;
  const choices = listed && ownerKey ? { ...listed, sessions: listed.sessions.filter((s) => s.key !== ownerKey), recent: listed.recent.filter((s) => s.key !== ownerKey) } : listed;
  /** There is someone to pick: the box's button hands over (no owner), or sends to the owner unless another is picked. */
  const picks = local && offersHandOver(choices);
  const handsOver = picks && !owner;
  const { state, note } = useStateLines(agent, handsOver);
  const size = useChatWidth(boot.id);
  const paneId = useId();
  // The draft is not the pane's own: with a Dev panel there it outlives the pane (ask-draft.ts).
  const [draft] = useState(() => takeDraft(boot.id));
  const { text, busy, replyTo, offeredFor, note: chatStatus, handing } = useStore(draft);
  const setText = (next: string): void => draft.setState({ text: next });
  const setReplyTo = (next: ChatMessage | null): void => draft.setState({ replyTo: next });
  const setChatStatus = (next: string): void => draft.setState({ note: next });
  const keeps = useShell((state) => !!state.report.dev);
  useEffect(() => () => leaveDraft(draft, !!useShell.getState().report.dev), [draft]);
  // The chat is for signed-in people who may comment; only the owner chooses who takes part.
  const ownsChat = !!boot.cloud && role === 'owner';
  const directedAvailable = !!boot.cloud?.user && (role === 'owner' || role === 'editor' || role === 'commenter');
  const [roster, setRoster] = useState<ChatRoster | null>(null);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [chatLoadedFor, setChatLoadedFor] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);
  const [menu, setMenu] = useState(true);
  const [reload, setReload] = useState(0);
  /** The participants section under the head is open. */
  const [people, setPeople] = useState(false);
  const [allEmoji, setAllEmoji] = useState(false);
  /** The host answered that the owner is no participant yet: the artifact has no directed chat (not: still loading, or the read failed). */
  const [chatOff, setChatOff] = useState(false);
  /** Directed messages first shown in this pane: they keep their "new" mark after they are marked as received. */
  const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set());
  const marking = useRef(new Set<string>());
  // `offeredFor` is recorded when directed chat is offered rather than when the roster answers: an addressed draft
  // stays directed if directed chat goes away, also while the roster is loading or was refused.
  const held = holdsDirectedDrafts(offeredFor, boot.id, directedAvailable);
  const readingChat = useRef<AbortController | null>(null);
  useEffect(() => {
    setRoster(null); setChat([]); setChatLoadedFor(null); setChatOff(false); setPeople(false); setFresh(new Set());
    setEditing(null); setDeleting(null); setPictures([]); setUploading(0); setRowMenu(null); setAllEmoji(false); setShownId(null);
    marking.current.clear(); moveDraft(draft, boot.id);
  }, [boot.id]);
  useEffect(() => {
    if (directedAvailable) draft.setState({ offeredFor: boot.id });
  }, [boot.id, directedAvailable]);
  useEffect(() => {
    // Losing the role (or the host) while the pane is open takes the directed history and its actions away.
    if (!directedAvailable) { setRoster(null); setChat([]); setChatLoadedFor(null); setChatOff(false); setPeople(false); return; }
    const controller = new AbortController();
    readingChat.current = controller;
    void chatRequest<ChatRoster>(boot.id, 'participants', {}, controller.signal).then(async (next) => {
      if (controller.signal.aborted) return;
      setRoster(next); setChatOff(false);
      const history = await chatRequest<{ items: ChatMessage[] }>(boot.id, 'history', {}, controller.signal);
      if (!controller.signal.aborted) {
        setChat(history.items);
        setChatLoadedFor(boot.id);
      }
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      setChatLoadedFor(null);
      if (error instanceof DirectedChatError && [401, 403, 404].includes(error.status)) { setRoster(null); setChat([]); setChatOff(error.status === 403); return; }
      setChatStatus('Não foi possível consultar as mensagens dirigidas.');
    }).finally(() => {
      if (readingChat.current === controller) readingChat.current = null;
    });
    return () => {
      controller.abort();
      if (readingChat.current === controller) readingChat.current = null;
    };
  }, [boot.id, directedAvailable, reload]);
  const chatEnabled = showsDirectedChat(directedAvailable, roster);
  useEffect(() => {
    // AskPane is unmounted when closed. Never poll for an unenrolled artifact
    // or an invisible/offline tab; a tab nobody looks at never marks a message as received.
    if (!chatEnabled) return;
    let lastRefresh = -Infinity;
    const refreshIfVisible = () => {
      if (document.visibilityState !== 'visible' || !navigator.onLine || readingChat.current || draft.getState().busy) return;
      const now = performance.now();
      if (now - lastRefresh < 1_000) return; // The same foreground event can also focus the window.
      lastRefresh = now;
      setReload((n) => n + 1);
    };
    const poll = window.setInterval(refreshIfVisible, 30_000);
    document.addEventListener('visibilitychange', refreshIfVisible);
    window.addEventListener('focus', refreshIfVisible);
    window.addEventListener('online', refreshIfVisible);
    return () => {
      window.clearInterval(poll);
      document.removeEventListener('visibilitychange', refreshIfVisible);
      window.removeEventListener('focus', refreshIfVisible);
      window.removeEventListener('online', refreshIfVisible);
    };
  }, [boot.id, chatEnabled]);
  // A message shown to the person is received: there is no button to press for it. Only a visible tab does it, once
  // for each message; one the host refuses is tried again at the next read.
  const unreceived = chatEnabled ? unreceivedIds(chat, roster.self) : [];
  const unreceivedKey = unreceived.join(' ');
  useEffect(() => {
    if (!unreceivedKey) return;
    const artifactId = boot.id;
    const mark = (): void => {
      if (document.visibilityState !== 'visible') return;
      const ids = unreceivedKey.split(' ').filter((id) => !marking.current.has(id));
      if (!ids.length) return;
      for (const id of ids) marking.current.add(id);
      setFresh((prev) => new Set([...prev, ...ids]));
      void Promise.allSettled(ids.map((id) => chatRequest(artifactId, 'ack', { message_id: id }))).then((results) => {
        if (useShell.getState().boot?.id !== artifactId) return;
        results.forEach((result, i) => { if (result.status === 'rejected') marking.current.delete(ids[i]!); });
        if (results.some((result) => result.status === 'rejected')) setChatStatus('Não foi possível marcar a mensagem como recebida. Uma nova tentativa será feita.');
        if (results.some((result) => result.status === 'fulfilled')) setReload((n) => n + 1);
      });
    };
    mark();
    document.addEventListener('visibilitychange', mark);
    return () => document.removeEventListener('visibilitychange', mark);
  }, [boot.id, unreceivedKey, reload]);
  const entries = chatTimeline(sent, chatEnabled ? chat : []);
  // The first message the person has not seen yet: the "Novas" line goes over it.
  const firstNewId = chat.find((m) => m.sender_id !== roster?.self && (fresh.has(m.id) || unreceived.includes(m.id)))?.id;
  const nameOf = (message: ChatMessage): string =>
    message.sender_id === roster?.self ? 'Você' : message.sender_label ?? roster?.participants.find((p) => p.id === message.sender_id)?.label ?? 'Participante';
  /** Pictures uploaded for the message being written. */
  const [pictures, setPictures] = useState<ChatImage[]>([]);
  const [uploading, setUploading] = useState(0);
  const filePick = useRef<HTMLInputElement>(null);
  const addPictures = (files: Iterable<File>): void => {
    const artifactId = boot.id;
    const room = CHAT_IMAGES_PER_MESSAGE - pictures.length - uploading;
    const chosen = [...files].filter((file) => file.type.startsWith('image/'));
    if (chosen.length > room) setChatStatus('Cada mensagem leva até ' + CHAT_IMAGES_PER_MESSAGE + ' imagens.');
    for (const file of chosen.slice(0, Math.max(0, room))) {
      setUploading((n) => n + 1);
      uploadChatImage(artifactId, file).then(
        (image) => { if (useShell.getState().boot?.id === artifactId) setPictures((prev) => [...prev, image]); },
        () => { if (useShell.getState().boot?.id === artifactId) setChatStatus('Não foi possível enviar a imagem. Use PNG, JPEG, WebP ou GIF.'); },
      ).finally(() => { if (useShell.getState().boot?.id === artifactId) setUploading((n) => Math.max(0, n - 1)); });
    }
  };
  const removePicture = (id: string): void => {
    setPictures((prev) => prev.filter((p) => p.id !== id));
    void chatRequest(boot.id, 'drop_image', { image_id: id }).catch(() => undefined);
  };
  /** The own message whose words are in the box to be changed, and the one waiting for a yes to be deleted. */
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  const [deleting, setDeleting] = useState<ChatMessage | null>(null);
  const react = (message: ChatMessage, emoji: string): void => {
    const mine = !!roster && !!message.reactions?.some((r) => r.emoji === emoji && r.by.includes(roster.self));
    chatRequest(boot.id, 'react', { message_id: message.id, emoji, ...(mine ? { remove: true } : {}) })
      .then(() => setReload((n) => n + 1), () => setChatStatus('Não foi possível reagir. Tente de novo.'));
  };
  const pin = (message: ChatMessage): void => {
    chatRequest(boot.id, 'pin', { message_id: message.id, ...(message.pinned_at ? { remove: true } : {}) })
      .then(() => { setChatStatus(message.pinned_at ? 'Mensagem desafixada.' : 'Mensagem fixada.'); setReload((n) => n + 1); },
        () => setChatStatus('Não foi possível fixar. Tente de novo.'));
  };
  /** The message the pane was last taken to (a link, or a click on a pinned one): it flashes once. */
  const [shownId, setShownId] = useState<string | null>(null);
  const goTo = (id: string): void => {
    const row = [...(log.current?.querySelectorAll<HTMLElement>('[data-message-id]') ?? [])].find((el) => el.dataset.messageId === id);
    if (!row) return;
    row.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    setShownId(id);
    window.setTimeout(() => setShownId((now) => (now === id ? null : now)), 1600);
  };
  const startEdit = (message: ChatMessage): void => {
    setEditing(message); setDeleting(null); setText(message.text);
    requestAnimationFrame(() => input.current?.focus());
  };
  const stopEdit = (): void => { setEditing(null); setText(''); };
  const confirmDelete = (): void => {
    if (!deleting) return;
    const id = deleting.id;
    setDeleting(null);
    chatRequest(boot.id, 'delete', { message_id: id })
      .then(() => { setChatStatus('Mensagem apagada.'); setReload((n) => n + 1); }, () => setChatStatus('Não foi possível apagar. Tente de novo.'));
  };
  const [rowMenu, setRowMenu] = useState<{ message: ChatMessage; x: number; y: number } | null>(null);
  useEffect(() => { if (!rowMenu) setAllEmoji(false); }, [rowMenu]);
  const aliasOf = (id: string): string | undefined => roster?.participants.find((p) => p.id === id)?.alias;
  /** Starts (or adds) a mention of one participant in the box. */
  const mention = (alias: string): void => {
    const next = (text && !/\s$/.test(text) ? text + ' ' : text) + '@' + alias + ' ';
    setText(next); setMenu(false); setChatStatus('');
    requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(next.length, next.length); });
  };
  const placeOf = (id: string): number => roster?.participants.findIndex((p) => p.id === id) ?? -1;
  const ownName = boot.cloud?.user?.name ?? '';
  const statusId = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  /** The picker's Hand over, for the Enter key in the box. */
  const handOverNow = useRef<(() => void) | null>(null);
  const log = useRef<HTMLOListElement>(null);
  // Counted as claude.ai's Ask box counts it: the trimmed text in UTF-8 bytes. A longer draft stays here to edit.
  const trimmed = text.trim();
  const tooLong = utf8Bytes(trimmed) > MAX_ASK_BYTES;
  const { directed, destinations } = directedRoute(trimmed, roster, { available: directedAvailable, held, replying: replyTo !== null });
  // A directed message may be pictures alone; nothing is sent while one is still uploading.
  const canSend = editing ? !busy && trimmed !== '' && !tooLong && trimmed !== editing.text.trim()
    : !busy && !uploading && (trimmed !== '' || (directed && pictures.length > 0)) && !tooLong && (!directed || !!destinations?.length);
  const prefix = directedAvailable && menu ? mentionPrefix(text, cursor) : null;
  const suggestions = prefix === null || !roster ? [] : roster.participants
    .filter((p) => p.id !== roster.self && (p.alias.toLowerCase().startsWith(prefix.toLowerCase()) || p.label.toLowerCase().startsWith(prefix.toLowerCase())))
    // An exact alias comes first, so Enter after typing the whole name picks that person, not a longer one.
    .sort((a, b) => Number(b.alias.toLowerCase() === prefix.toLowerCase()) - Number(a.alias.toLowerCase() === prefix.toLowerCase()))
    .slice(0, 8);
  function choosePerson(person: ChatPerson) {
    if (prefix === null || draft.getState().text !== text) return;
    const next = applyChatMention(text, cursor, person.alias);
    if (!next) return;
    setText(next.text); setMenu(false);
    requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(next.caret, next.caret); });
  }
  function startReply(message: ChatMessage) {
    const person = roster?.participants.find((p) => p.id === message.sender_id);
    if (!person || person.id === roster?.self) return;
    setReplyTo(message); setText('@' + person.alias + ' '); setMenu(false);
    input.current?.focus();
  }

  // Opened by the person, the message box takes the focus; opened by the Shell, the page keeps it.
  useEffect(() => {
    if (useShell.getState().askByPerson) input.current?.focus();
  }, []);
  const lastReply = sent.at(-1)?.reply ?? '';
  // A link that names a message takes the pane to it once, when the conversation first holds it.
  const linked = useRef(linkedChatMessage(location.href));
  useEffect(() => {
    if (linked.current && chat.some((m) => m.id === linked.current)) {
      const id = linked.current;
      linked.current = null;
      requestAnimationFrame(() => goTo(id));
      return;
    }
    log.current?.lastElementChild?.scrollIntoView({ block: 'end' });
  }, [sent.length, lastReply, chat.length]);

  const submit = async (): Promise<void> => {
    if (!canSend || draft.getState().busy) return;
    draft.setState({ busy: true });
    try {
      if (editing) {
        await chatRequest(boot.id, 'edit', { message_id: editing.id, text: trimmed });
        setChatStatus('Mensagem editada.');
        setEditing(null); setText(''); setReload((n) => n + 1);
      } else if (directed && destinations?.length) {
        const signature = JSON.stringify([boot.id, trimmed, destinations, replyTo?.id, pictures.map((p) => p.id)]);
        const out = await chatRequest<{ status: string }>(boot.id, 'send', {
          to: destinations, text: trimmed, request_id: requestKey(draft, signature), ...(replyTo ? { reply_to: replyTo.id } : {}),
          ...(pictures.length ? { images: pictures.map((p) => p.id) } : {}),
        });
        if (out.status !== 'stored') throw new Error('Unconfirmed send');
        setChatStatus('Mensagem gravada. Cada agente a recebe quando ler o chat.');
        clearDraft(draft); setPictures([]); setReload((n) => n + 1);
      } else if (await ask(text, agent)) setText('');
    } catch {
      setChatStatus(editing ? 'Não foi possível editar. Tente de novo.' : 'Envio não confirmado. Tente novamente sem mudar o texto para evitar duplicação.');
    } finally {
      draft.setState({ busy: false });
    }
  };

  /**
   * What goes to the session with the artifact: what is in the box. An empty artifact's prompt (what to make, and how
   * to take it over) follows it, as on its page; a written one with nothing in the box is handed over as it is.
   */
  const handOverRequest = (): { text: string; shown: string } | null => {
    if (boot.empty && boot.prompt) return { text: withBrief(trimmed, boot.prompt), shown: trimmed || t('emptyHandOverShown') };
    return trimmed ? { text: trimmed, shown: trimmed } : null;
  };
  const send = (): void => {
    if (picks && !directed) handOverNow.current?.();
    else void submit();
  };
  const sendLabel = t(owner?.wakeMode === 'draft' ? 'sendToConversation' : 'sendToAgent', { agent });
  const placeholder = t(boot.empty && !owner ? 'emptyBrief' : 'askPlaceholder');

  const takesOver = assignable && !!choices && !handsOver && !boot.empty;
  const chatEmpty = !sent.length && !chat.length && !takesOver && (!directedAvailable || chatLoadedFor === boot.id);
  return (
    <aside
      id={paneId}
      aria-label={t('messageAgent', { agent })}
      className="chat-panel"
      data-narrow={size.width === null ? '' : undefined}
      style={size.width === null ? undefined : { width: size.width }}
    >
      {size.width === null ? null : <ChatEdge key={boot.id} controls={paneId} size={size} width={size.width} />}
      <div className="chat-head">
        <h2>{chatEnabled ? 'Conversa' : t('ask')}</h2>
        {ownsChat ? <IconButton label="Participantes do chat" active={people} icon={<Users className="size-4" />} size="lg" onClick={() => setPeople((open) => !open)} /> : null}
        <IconButton label={t('hideAsk')} icon={<X className="size-4" />} size="lg" onClick={() => showAsk(false)} />
      </div>
      {ownsChat && people ? <ChatParticipants key={boot.id} artifactId={boot.id} ownName={boot.cloud?.user?.name ?? ''} onChanged={() => setReload((n) => n + 1)} /> : null}
      {chatEnabled ? null : (
        <p className="chat-note">
          <StatusDot state={ownerStatus} className="mr-1.5" />
          <span className="text-fg">{state}</span>
          {note ? <> · {note}</> : null}
        </p>
      )}
      <div className="chat-body">
        {takesOver ? <TakeOverPrompt choices={choices} /> : null}
        {chatOff && ownsChat && !people ? <p className="mb-3.5 mt-0 text-xs text-fg-muted">
          Para conversar aqui com outros agentes, <button type="button" className="rounded-sm text-accent underline underline-offset-2 hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent" onClick={() => setPeople(true)}>ative as menções</button>.
        </p> : null}
        {chatEnabled && pinnedMessages(chat).length ? <section aria-label="Mensagens fixadas" className="sticky top-0 z-10 -mx-1 mb-2 rounded-lg border border-line bg-surface px-1 py-1 shadow-sm motion-safe:animate-[oa-rise_180ms_ease-out]">
          <ul className="m-0 flex max-h-24 list-none flex-col overflow-y-auto p-0">
            {pinnedMessages(chat).map((m) => <li key={m.id}>
              <button type="button" onClick={() => goTo(m.id)} title="Ir para a mensagem"
                className="flex w-full items-center gap-1.5 rounded-control px-1.5 py-1 text-left text-xs text-fg-muted transition-colors duration-100 hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent">
                <Pin aria-hidden className="size-3 shrink-0" />
                <span className="shrink-0 font-medium text-fg">{m.sender_id === roster?.self ? 'Você' : nameOf(m)}</span>
                <span className="min-w-0 truncate">{excerpt(m.text, 80) || 'Imagem'}</span>
              </button>
            </li>)}
          </ul>
        </section> : null}
        {/* Outside the list: it is no message. */}
        {chatEmpty ? <p className="chat-state">{t('chatEmpty')}</p> : null}
        <ol ref={log} className={chatEnabled ? 'm-0 flex list-none flex-col gap-0 p-0' : 'chat-list'}>
          {entries.map((entry, at) => {
            if (entry.kind === 'ask') {
              const message = entry.ask;
              if (!chatEnabled) {
                return (
                  <Fragment key={message.id ?? `${message.at}-${entry.index}`}>
                    <MessageCard said={`${t('youAlone')} · ${ago(message.at)} · ${t(deliveryKey(message, !!cloudAgent))}`}>
                      <div className="whitespace-pre-wrap break-words">{message.text}</div>
                    </MessageCard>
                    {message.reply ? (
                      <MessageCard data-testid="ask-reply" said={`${agent}${message.repliedAt ? ` · ${ago(message.repliedAt)}` : ''}`}>
                        <AskReplyBody text={message.reply} artifactId={boot.id} />
                      </MessageCard>
                    ) : null}
                  </Fragment>
                );
              }
              return (
                <Fragment key={message.id ?? `${message.at}-${entry.index}`}>
                  <li className="max-w-[92%] self-end whitespace-pre-wrap break-words rounded-2xl bg-surface-2 px-3 py-2 text-[13px]">
                    {message.text}
                    <span className="mt-0.5 block text-[11px] text-fg-muted">
                      {ago(message.at)} · {t(deliveryKey(message, !!cloudAgent))}
                    </span>
                  </li>
                  {message.reply ? (
                    <li data-testid="ask-reply" className="max-w-[94%] self-start rounded-2xl border border-line bg-surface px-3 py-2.5 text-[13px] leading-relaxed text-fg">
                      <AskReplyBody text={message.reply} artifactId={boot.id} />
                      <span className="mt-1.5 block text-[11px] text-fg-muted">
                        {agent}
                        {message.repliedAt ? ` · ${ago(message.repliedAt)}` : ''}
                      </span>
                    </li>
                  ) : null}
                </Fragment>
              );
            }
            if (!roster) return null;
            const message = entry.message;
            const self = message.sender_id === roster.self;
            const from = roster.participants.find((p) => p.id === message.sender_id);
            const parent = message.reply_to ? chat.find((m) => m.id === message.reply_to) : undefined;
            const earlier = entries[at - 1];
            const before = earlier && earlier.kind !== 'ask' ? earlier.message : undefined;
            const newDay = !earlier || dayKey(earlier.kind === 'ask' ? earlier.ask.at : earlier.message.sent_at) !== dayKey(message.sent_at);
            const firstNew = message.id === firstNewId;
            const run = !newDay && !firstNew && continuesRun(before, message);
            const name = self ? 'Você' : nameOf(message);
            const gone = !!message.deleted_at;
            const receipts = self && !gone ? receiptLine(message, roster) : '';
            return (
              <Fragment key={message.id}>
                {newDay ? <li role="separator" className="mb-1 mt-3 flex items-center gap-2 text-[11px] text-fg-subtle first:mt-0">
                  <span className="h-px flex-1 bg-line" />{dayLabel(message.sent_at)}<span className="h-px flex-1 bg-line" />
                </li> : null}
                {firstNew ? <li role="separator" className="my-1 flex items-center gap-2 text-[11px] font-medium text-accent">
                  <span className="h-px flex-1 bg-accent opacity-40" />Novas
                </li> : null}
                <li data-testid="directed-message" data-message-id={message.id} onContextMenu={(event) => { if (gone) return; event.preventDefault(); setRowMenu({ message, x: event.clientX, y: event.clientY }); }}
                  {...(gone ? {} : longPress((x, y) => setRowMenu({ message, x, y })))}
                  className={cn('group relative -mx-2 flex gap-2.5 rounded-lg px-2 text-[13px] transition-colors duration-100 hover:bg-hover focus-within:bg-hover motion-safe:animate-[oa-rise_180ms_ease-out] [@media(hover:none)]:[-webkit-touch-callout:none]', (rowMenu?.message.id === message.id || shownId === message.id) && 'bg-hover', shownId === message.id && 'ring-1 ring-accent', run ? 'py-0.5' : 'mt-2 py-1')}>
                  {run ? <time dateTime={message.sent_at} className="w-6 shrink-0 select-none pt-1 text-center text-[9px] tabular-nums leading-none text-fg-subtle opacity-0 transition-opacity duration-100 group-focus-within:opacity-100 group-hover:opacity-100">{clockTime(message.sent_at)}</time> : <span className="pt-0.5"><ChatAvatar at={placeOf(message.sender_id)} name={self ? ownName || name : name} agent={!self && !roster.participants.find((p) => p.id === message.sender_id)?.person} /></span>}
                  <div className="min-w-0 flex-1">
                    {run ? null : <div className="flex items-baseline gap-1.5">
                      <span className="min-w-0 truncate font-medium text-fg">{name}</span>
                      <time dateTime={message.sent_at} title={new Date(message.sent_at).toLocaleString('pt-BR')} className="shrink-0 text-[11px] text-fg-subtle">{clockTime(message.sent_at)}</time>
                    </div>}
                    {message.reply_to && message.reply_to !== before?.id ? <div className="flex items-center gap-1 truncate text-[11px] text-fg-muted">
                      <CornerUpLeft aria-hidden className="size-3 shrink-0" />
                      <span className="min-w-0 truncate">{parent ? `${nameOf(parent)}: ${replyPreview(parent)}` : 'Resposta'}</span>
                    </div> : null}
                    {message.pinned_at && !gone ? <div className="flex items-center gap-1 text-[11px] text-fg-subtle"><Pin aria-hidden className="size-3" />Fixada</div> : null}
                    {gone ? <div className="italic leading-relaxed text-fg-subtle">Mensagem apagada</div> : null}
                    {message.text ? <div className="whitespace-pre-wrap break-words leading-relaxed text-fg">{message.text}
                      {message.edited_at ? <span className="ml-1 text-[11px] text-fg-subtle" title={'Editada em ' + new Date(message.edited_at).toLocaleString('pt-BR')}>(editada)</span> : null}
                    </div> : null}
                    {message.images?.length ? <div className="mt-1 flex flex-wrap gap-1.5">
                      {message.images.map((image) => <ChatPicture key={image.id} artifactId={boot.id} image={image} />)}
                    </div> : null}
                    {message.reactions?.length ? <div className="mt-1 flex flex-wrap gap-1">
                      {message.reactions.map((r) => {
                        const mine = r.by.includes(roster.self);
                        const who = reactionNames(r.by, roster);
                        return <button key={r.emoji} type="button" aria-pressed={mine} title={who} aria-label={`${r.emoji} ${r.by.length}: ${who}`} onClick={() => react(message, r.emoji)}
                          className={cn('flex h-6 items-center gap-1 rounded-full border px-1.5 text-xs transition-[transform,background-color,border-color] duration-100 motion-safe:active:scale-95 motion-safe:animate-[oa-rise_160ms_ease-out] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent',
                            mine ? 'border-accent bg-accent/10 text-fg' : 'border-line bg-surface text-fg-muted hover:bg-hover')}>
                          <span aria-hidden>{r.emoji}</span><span className="tabular-nums">{r.by.length}</span>
                        </button>;
                      })}
                    </div> : null}
                    {receipts ? <div className="mt-0.5 flex items-center gap-1 text-fg-subtle" title={receipts}>
                      <span className="sr-only">{receipts}</span>
                      {message.receipts.some((r) => r.ack_at) ? <Check aria-hidden className="size-3" /> : <Clock aria-hidden className="size-3" />}
                      {message.receipts.map((r) => {
                        const person = roster.participants.find((p) => p.id === r.recipient_id);
                        return <ChatAvatar key={r.recipient_id} at={placeOf(r.recipient_id)} name={person?.alias ?? '?'} small faded={!r.ack_at} agent={r.recipient_id !== roster.self && !person?.person} />;
                      })}
                    </div> : null}
                  </div>
                  {gone ? null : <div className="absolute right-1 top-1 flex rounded-control bg-surface opacity-0 shadow-sm transition-opacity duration-100 focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:not-focus-within:pointer-events-none">
                    <IconButton size="sm" label="Reagir" aria-haspopup="menu" icon={<SmilePlus className="size-3.5" />}
                      onClick={(event) => { const box = event.currentTarget.getBoundingClientRect(); setRowMenu({ message, x: box.left, y: box.bottom }); }} />
                    {!self && from ? <IconButton size="sm" label="Responder" icon={<CornerUpLeft className="size-3.5" />} disabled={busy} onClick={() => startReply(message)} /> : null}
                    <IconButton size="sm" label="Mais ações" aria-haspopup="menu" icon={<MoreHorizontal className="size-3.5" />}
                      onClick={(event) => { const box = event.currentTarget.getBoundingClientRect(); setRowMenu({ message, x: box.left, y: box.bottom }); }} />
                  </div>}
                </li>
              </Fragment>
            );
          })}
        </ol>
        {/* One menu for the rows: a right-click on a message, or its "more" button, opens it there. */}
        <Menu open={!!rowMenu} onOpenChange={(open) => { if (!open) setRowMenu(null); }} trigger={<span aria-hidden className="pointer-events-none fixed size-0" />} {...(rowMenu ? { at: { x: rowMenu.x, y: rowMenu.y } } : {})}>
          {rowMenu ? <div role="group" aria-label="Reagir" className="flex gap-0.5 px-1 pb-1">
            {QUICK_REACTIONS.map((emoji) => <button key={emoji} type="button" aria-label={'Reagir com ' + emoji}
              aria-pressed={!!rowMenu.message.reactions?.some((r) => r.emoji === emoji && r.by.includes(roster?.self ?? ''))}
              onClick={() => { react(rowMenu.message, emoji); setRowMenu(null); }}
              className="grid size-8 place-items-center rounded-control text-base hover:bg-hover motion-safe:transition-transform motion-safe:duration-100 motion-safe:hover:scale-110 motion-safe:active:scale-95 aria-pressed:bg-accent/10 focus-visible:outline-2 focus-visible:outline-accent">{emoji}</button>)}
            <button type="button" aria-label="Mais emojis" aria-expanded={allEmoji} onClick={() => setAllEmoji((open) => !open)}
              className="grid size-8 place-items-center rounded-control border border-line bg-surface-2 text-fg-muted transition-colors duration-100 hover:bg-hover aria-expanded:border-accent aria-expanded:text-fg focus-visible:outline-2 focus-visible:outline-accent"><Plus aria-hidden className="size-4" /></button>
          </div> : null}
          {/* Every emoji, with search: loaded the first time someone asks for it. */}
          {rowMenu && allEmoji ? <Suspense fallback={<div className="grid h-64 w-[17.5rem] max-w-full place-items-center border-t border-line text-xs text-fg-muted">Carregando…</div>}>
            <ChatEmojiPicker onPick={(emoji) => { const picked = oneEmoji(emoji); if (picked) react(rowMenu.message, picked); setRowMenu(null); }} />
          </Suspense> : null}
          {rowMenu && rowMenu.message.sender_id !== roster?.self && roster?.participants.some((p) => p.id === rowMenu.message.sender_id)
            ? <MenuItem icon={<CornerUpLeft className="size-4" />} disabled={busy} onSelect={() => startReply(rowMenu.message)}>Responder</MenuItem> : null}
          {rowMenu && rowMenu.message.sender_id !== roster?.self && aliasOf(rowMenu.message.sender_id)
            ? <MenuItem icon={<AtSign className="size-4" />} disabled={busy} onSelect={() => mention(aliasOf(rowMenu.message.sender_id)!)}>Mencionar @{aliasOf(rowMenu.message.sender_id)}</MenuItem> : null}
          <MenuItem icon={<Copy className="size-4" />} onSelect={() => { if (rowMenu) void copyText(rowMenu.message.text).then(() => setChatStatus('Texto copiado.')); }}>Copiar texto</MenuItem>
          <MenuItem icon={<Link2 className="size-4" />} onSelect={() => { if (rowMenu) void copyText(chatMessageLink(location.href, rowMenu.message.id)).then(() => setChatStatus('Link da mensagem copiado.')); }}>Copiar link</MenuItem>
          {rowMenu ? <MenuItem icon={rowMenu.message.pinned_at ? <PinOff className="size-4" /> : <Pin className="size-4" />} onSelect={() => pin(rowMenu.message)}>{rowMenu.message.pinned_at ? 'Desafixar' : 'Fixar'}</MenuItem> : null}
          {rowMenu && rowMenu.message.sender_id === roster?.self && rowMenu.message.text
            ? <MenuItem icon={<Pencil className="size-4" />} disabled={busy} onSelect={() => startEdit(rowMenu.message)}>Editar</MenuItem> : null}
          {rowMenu && rowMenu.message.sender_id === roster?.self
            ? <MenuItem icon={<Trash2 className="size-4" />} onSelect={() => { setDeleting(rowMenu.message); setEditing(null); }}>Apagar</MenuItem> : null}
        </Menu>
        <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">
          {fresh.size > 0 ? (fresh.size === 1 ? '1 mensagem nova' : fresh.size + ' mensagens novas') : ''}
        </span>
      </div>
      <div className="chat-foot">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
        >
          {deleting ? <div role="alertdialog" aria-label="Apagar mensagem" className="mb-1.5 flex items-center gap-1.5 rounded-lg bg-surface-2 py-1 pl-2.5 pr-1 text-xs text-fg motion-safe:animate-[oa-rise_160ms_ease-out]">
            <span className="min-w-0 flex-1 truncate">Apagar "{excerpt(deleting.text, 36) || 'imagem'}"? Não dá para desfazer.</span>
            <Button type="button" size="sm" variant="ghost" onClick={() => setDeleting(null)}>Cancelar</Button>
            <Button type="button" size="sm" variant="danger" autoFocus onClick={confirmDelete}>Apagar</Button>
          </div> : null}
          {editing ? <div className="mb-1.5 flex items-center gap-1 rounded-lg bg-surface-2 py-0.5 pl-2.5 pr-0.5 text-xs text-fg-muted motion-safe:animate-[oa-rise_160ms_ease-out]">
            <Pencil aria-hidden className="size-3 shrink-0" />
            <span className="min-w-0 flex-1 truncate">Editando mensagem</span>
            <IconButton size="sm" label="Cancelar edição" icon={<X className="size-3.5" />} onClick={stopEdit} />
          </div> : null}
          {replyTo ? <div className="mb-1.5 flex items-center gap-1 rounded-lg bg-surface-2 py-0.5 pl-2.5 pr-0.5 text-xs text-fg-muted">
            <span className="min-w-0 flex-1 truncate">Respondendo a {nameOf(replyTo)}: {excerpt(replyTo.text) || 'Imagem'}</span>
            <IconButton size="sm" noTooltip label="Sair da resposta encadeada" icon={<X className="size-3.5" />} onClick={() => { setReplyTo(null); input.current?.focus(); }} />
          </div> : null}
          {chatEnabled ? (
            <>
              <div className="rounded-xl border border-line bg-surface-2 focus-within:border-accent"
                onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
                onDrop={(event) => { if (event.dataTransfer.files.length) { event.preventDefault(); addPictures(event.dataTransfer.files); } }}>
                {pictures.length || uploading ? <div className="flex flex-wrap gap-2 px-3 pt-3">
                  {pictures.map((image) => <ChatPicture key={image.id} artifactId={boot.id} image={image} onRemove={() => removePicture(image.id)} />)}
                  {uploading ? <span role="status" className="grid h-14 place-items-center px-1 text-[11px] text-fg-muted">Enviando imagem…</span> : null}
                </div> : null}
                <textarea
                  ref={input}
                  rows={1}
                  value={text}
                  placeholder="Mensagem… use @ para mencionar"
                  aria-label="Mensagem"
                  aria-invalid={tooLong || undefined}
                  aria-describedby={tooLong ? statusId : undefined}
                  // A draft that outlives the pane is not added to on its way: it goes whole once it is sent.
                  readOnly={busy && (directed || keeps)}
                  onChange={(event) => { setText(event.target.value); setCursor(event.target.selectionStart); setMenu(true); setChatStatus(''); }}
                  onSelect={(event) => setCursor(event.currentTarget.selectionStart)}
                  onPaste={(event) => {
                    const files = [...event.clipboardData.files].filter((file) => file.type.startsWith('image/'));
                    if (files.length) { event.preventDefault(); addPictures(files); }
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape' && suggestions.length && !isComposingKey(event.nativeEvent)) { event.preventDefault(); setMenu(false); return; }
                    if (event.key === 'ArrowDown' && suggestions.length && !isComposingKey(event.nativeEvent)) {
                      event.preventDefault(); document.getElementById(statusId + '-mention-0')?.focus(); return;
                    }
                    if (event.key === 'Enter' && !event.shiftKey && !isComposingKey(event.nativeEvent)) {
                      event.preventDefault();
                      // With a mention suggestion open, Enter accepts the first one and never sends the draft.
                      if (suggestions[0]) { choosePerson(suggestions[0]); return; }
                      send();
                    }
                  }}
                  className="block max-h-[40vh] min-h-9 w-full resize-none border-0 bg-transparent px-3 pb-1 pt-2.5 text-[13px] text-fg outline-none [field-sizing:content] placeholder:text-fg-subtle"
                />
                <div className="flex items-center gap-1 px-1.5 pb-1.5">
                  <IconButton size="md" label="Mencionar alguém" icon={<AtSign className="size-4" />} disabled={busy} onClick={() => {
                    const el = input.current; const start = el?.selectionStart ?? text.length;
                    const next = text.slice(0, start) + (start > 0 && !/\s$/.test(text.slice(0, start)) ? ' @' : '@') + text.slice(start);
                    const caret = next.length - (text.length - start);
                    setText(next); setCursor(caret); setMenu(true); setChatStatus('');
                    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(caret, caret); });
                  }} />
                  <IconButton size="md" label="Anexar imagem" icon={<ImagePlus className="size-4" />} disabled={busy || pictures.length + uploading >= CHAT_IMAGES_PER_MESSAGE}
                    onClick={() => filePick.current?.click()} />
                  <input ref={filePick} type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden tabIndex={-1}
                    onChange={(event) => { if (event.target.files) addPictures(event.target.files); event.target.value = ''; }} />
                  <span className="flex-1" />
                  <IconButton type="submit" size="md" label={directed ? 'Enviar para mencionados' : sendLabel} icon={<ArrowUp className="size-4" />} disabled={!canSend}
                    className="rounded-full bg-accent text-white hover:bg-accent hover:text-white hover:opacity-90 disabled:bg-hover disabled:text-fg-subtle disabled:opacity-100" />
                </div>
              </div>
              {suggestions.length ? <ul aria-label="Sugestões de menção" className="m-0 mt-1.5 max-h-40 list-none overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-popup">
                {suggestions.map((p, i) => <li key={p.id}><Button size="md" variant="ghost" className="w-full justify-start" type="button" id={statusId + '-mention-' + i}
                  onClick={() => choosePerson(p)} onKeyDown={(event) => {
                    if (event.key === 'Escape') { event.preventDefault(); setMenu(false); input.current?.focus(); return; }
                    const next = nextMentionFocus(event.key, i, suggestions.length);
                    if (next === null) return;
                    event.preventDefault();
                    if (next < 0) input.current?.focus();
                    else document.getElementById(statusId + '-mention-' + next)?.focus();
                  }}>
                  <span className="font-medium">@{p.alias}</span>
                  {p.label.toLowerCase() === p.alias.toLowerCase() ? null : <span className="min-w-0 truncate text-fg-muted">{p.label}</span>}
                </Button></li>)}
              </ul> : null}
              {picks && !directed ? null : (
                <p role="status" className={`mb-0 mt-1 min-h-4 text-xs ${tooLong ? 'text-danger' : 'text-fg-muted'}`}>
                  {tooLong ? <span id={statusId}>{t('askTooLong')}</span> : chatStatus || (directed && !destinations?.length ? (directedAvailable ? 'Escolha uma @menção autorizada.' : 'Mensagens dirigidas indisponíveis. O rascunho foi mantido; tire a @menção para perguntar ao agente.') : status)}
                </p>
              )}
            </>
          ) : (
            <>
              <div className="chat-answer">
                <textarea
                  ref={input}
                  rows={1}
                  value={text}
                  placeholder={placeholder}
                  aria-label={placeholder}
                  aria-invalid={tooLong || undefined}
                  aria-describedby={tooLong ? statusId : undefined}
                  // A draft that outlives the pane is not added to on its way: it goes whole once it is sent.
                  readOnly={busy && (directed || keeps)}
                  onChange={(event) => { setText(event.target.value); setCursor(event.target.selectionStart); setMenu(true); setChatStatus(''); }}
                  onSelect={(event) => setCursor(event.currentTarget.selectionStart)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape' && suggestions.length && !isComposingKey(event.nativeEvent)) { event.preventDefault(); setMenu(false); return; }
                    if (event.key === 'ArrowDown' && suggestions.length && !isComposingKey(event.nativeEvent)) {
                      event.preventDefault(); document.getElementById(statusId + '-mention-0')?.focus(); return;
                    }
                    if (event.key === 'Enter' && !event.shiftKey && !isComposingKey(event.nativeEvent)) {
                      event.preventDefault();
                      // With a mention suggestion open, Enter accepts the first one and never sends the draft.
                      if (suggestions[0]) { choosePerson(suggestions[0]); return; }
                      send();
                    }
                  }}
                  className="chat-field"
                />
                {suggestions.length ? <ul aria-label="Sugestões de menção" className="m-0 max-h-40 list-none overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-popup">
                  {suggestions.map((p, i) => <li key={p.id}><Button size="md" variant="ghost" className="w-full justify-start" type="button" id={statusId + '-mention-' + i}
                    onClick={() => choosePerson(p)} onKeyDown={(event) => {
                      if (event.key === 'Escape') { event.preventDefault(); setMenu(false); input.current?.focus(); return; }
                      const next = nextMentionFocus(event.key, i, suggestions.length);
                      if (next === null) return;
                      event.preventDefault();
                      if (next < 0) input.current?.focus();
                      else document.getElementById(statusId + '-mention-' + next)?.focus();
                    }}>
                    <span className="font-medium">@{p.alias}</span>
                    {p.label.toLowerCase() === p.alias.toLowerCase() ? null : <span className="min-w-0 truncate text-fg-muted">{p.label}</span>}
                  </Button></li>)}
                </ul> : null}
                {picks && !directed ? null : (
                  <Button type="submit" size="lg" variant="primary" className="chat-send" disabled={!canSend}>
                    {directed ? 'Enviar para mencionados' : sendLabel}
                  </Button>
                )}
              </div>
              {picks && !directed ? null : (
                <p role="status" className={`m-0 text-xs not-empty:mt-1.5 ${tooLong ? 'text-danger' : 'text-fg-muted'}`}>
                  {tooLong ? <span id={statusId}>{t('askTooLong')}</span> : chatStatus || (directed && !destinations?.length ? (directedAvailable ? 'Escolha uma @menção autorizada.' : 'Mensagens dirigidas indisponíveis. O rascunho foi mantido; tire a @menção para perguntar ao agente.') : status)}
                </p>
              )}
            </>
          )}
          {/* Someone to pick: who gets it is chosen beside the button. Nobody owns it: sending is handing it over. */}
          {picks && !directed ? (
            <div className="mt-2.5">
              {tooLong ? (
                <p id={statusId} role="status" className="mb-1.5 mt-0 text-xs text-danger">
                  {t('askTooLong')}
                </p>
              ) : null}
              {owner ? null : <p className="mb-1.5 mt-0 text-xs font-medium">{t('assignTo')}</p>}
              <HandOverPicker
                inChat
                choices={choices}
                testid="assign"
                request={handOverRequest}
                disabled={tooLong}
                onDone={() => clearDraft(draft)}
                flight={{ busy, status: handing, set: (now, said) => draft.setState({ busy: now, handing: said }) }}
                submitRef={handOverNow}
                {...(owner
                  ? { stay: { label: `${owner.harnessTitle ?? owner.harness} · ${t('currentSession')}`, button: sendLabel, send: () => void submit(), disabled: !canSend, status } }
                  : {})}
              />
              {owner ? null : <IdleApps choices={choices} />}
            </div>
          ) : null}
        </form>
      </div>
    </aside>
  );
}
