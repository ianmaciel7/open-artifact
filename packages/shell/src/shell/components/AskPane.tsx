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

import { Copy, X } from 'lucide-react';
import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useStore } from 'zustand';
import { MAX_ASK_BYTES, utf8Bytes } from '@openartifactsai/protocol';
import { Button, IconButton, isComposingKey } from '@openartifactsai/ui';
import { StatusDot } from '../../components/OwnerBadge.tsx';
import { ago, copyText } from '../../lib/format.ts';
import { cloudAskLine } from '../../lib/cloud.ts';
import { t, type MessageKey } from '../../lib/i18n.ts';
import { ask, showAsk } from '../actions.ts';
import { clearDraft, leaveDraft, moveDraft, requestKey, takeDraft } from '../ask-draft.ts';
import { DirectedChatError, applyChatMention, chatRequest, defaultAlias, directedRoute, holdsDirectedDrafts, mentionPrefix, nextMentionFocus, showsDirectedChat, type ChatMessage, type ChatPerson, type ChatRoster } from '../directed-chat.ts';
import { openExternal } from '../bridge.ts';
import { useAgentName, useCloudAgent, useOwner, useOwnerState, useRole } from '../hooks.ts';
import { takeOverText, withBrief, type Delivery, type HandOverChoices, type SentMessage } from '../model.ts';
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

function ChatParticipants({ artifactId, onChanged }: { artifactId: string; onChanged: () => void }) {
  const [options, setOptions] = useState<RosterOptions | null>(null);
  const [alias, setAlias] = useState('');
  const [aliasEdited, setAliasEdited] = useState(false);
  const [connection, setConnection] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  async function load() {
    setOptions(await chatRequest<RosterOptions>(artifactId, 'roster_options'));
  }
  async function change(action: string, payload: Record<string, unknown>) {
    if (busy) return;
    setBusy(true); setStatus('');
    try {
      await chatRequest(artifactId, action, payload);
      await load();
      setAlias(''); setAliasEdited(false); setConnection(''); onChanged();
      setStatus('Participantes atualizados.');
    } catch { setStatus('Não foi possível atualizar. Confira a conexão e use um nome ainda não reservado.'); }
    finally { setBusy(false); }
  }
  return <details className="mt-2 text-xs" onToggle={(event) => {
    if (event.currentTarget.open) void load().catch(() => setStatus('Não foi possível carregar os participantes.'));
  }}>
    <summary className="cursor-pointer py-2">Participantes do chat</summary>
    {options ? <div className="space-y-2">
      {options.enabled ? <p>Adicionar uma conexão permite ler e responder somente às mensagens que ela receber neste artefato.</p> : null}
      {options.members.map((p) => <div key={p.id} className="flex items-center justify-between gap-2">
        <span>@{p.alias}</span>
        {options.wake_routes?.length ? <label className="flex items-center gap-1">Avisar na hora
          <select className="border border-line bg-surface p-1" value={p.wake || ''} disabled={busy}
            onChange={(e) => void change('set_wake', { member_id: p.id, wake: e.target.value || false })}>
            <option value="">Não avisar</option>
            {options.wake_routes.map((route) => <option key={route} value={route}>{route === 'webhook' ? 'Pelo app conectado' : 'Pela tarefa do Claude na nuvem'}</option>)}
          </select>
        </label> : null}
        <Button size="sm" disabled={busy} onClick={() => void change('disable_member', { member_id: p.id })}>Remover @{p.alias}</Button>
      </div>)}
      {options.enabled ? <label className="block">Conexão autorizada
        <select className="chat-field mt-1 block w-full" value={connection} onChange={(e) => {
          setConnection(e.target.value);
          const picked = options.candidates.find((c) => c.ref === e.target.value);
          if (picked && !aliasEdited) setAlias(defaultAlias(picked.label));
        }}>
          <option value="">Selecione uma conexão</option>
          {options.candidates.map(c => <option key={c.ref} value={c.ref}>{c.label} · {c.created_at.slice(0, 16)} UTC · {c.ref.slice(0, 6)}</option>)}
        </select>
      </label> : null}
      {(!options.enabled || options.candidates.length > 0) ? <label className="block">Nome da menção (sugerido pelo nome da conexão; você pode editar)
        <input className="chat-field mt-1 block w-full" value={alias} maxLength={32} onChange={(e) => { setAliasEdited(true); setAlias(e.target.value); }} />
      </label> : null}
      {options.enabled && !options.candidates.length ? <p>Nenhuma outra conexão elegível para adicionar.</p> : null}
      {(!options.enabled || options.candidates.length > 0) ? <Button size="sm" disabled={busy || !/^[a-z][a-z0-9_-]{0,31}$/i.test(alias) || (options.enabled && !connection)}
        onClick={() => void change(options.enabled ? 'enroll_member' : 'enable_chat', { connection, alias })}>
        {options.enabled ? 'Adicionar conexão' : 'Ativar menções neste artefato'}
      </Button> : null}
    </div> : null}
    <span role="status">{status}</span>
  </details>;
}

const DELIVERY: Record<Delivery, MessageKey> = { delivered: 'viaDelivered', drafted: 'viaDrafted', inbox: 'viaInbox', failed: 'viaFailed' };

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
  const directedAvailable = !!boot.cloud && role === 'owner';
  const [roster, setRoster] = useState<ChatRoster | null>(null);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [chatLoadedFor, setChatLoadedFor] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);
  const [menu, setMenu] = useState(true);
  const [reload, setReload] = useState(0);
  // `offeredFor` is recorded when directed chat is offered rather than when the roster answers: an addressed draft
  // stays directed if directed chat goes away, also while the roster is loading or was refused.
  const held = holdsDirectedDrafts(offeredFor, boot.id, directedAvailable);
  const readingChat = useRef<AbortController | null>(null);
  useEffect(() => {
    setRoster(null); setChat([]); setChatLoadedFor(null); moveDraft(draft, boot.id);
  }, [boot.id]);
  useEffect(() => {
    if (directedAvailable) draft.setState({ offeredFor: boot.id });
  }, [boot.id, directedAvailable]);
  useEffect(() => {
    // Losing the owner's role (or the host) while the pane is open takes the directed history and its actions away.
    if (!directedAvailable) { setRoster(null); setChat([]); setChatLoadedFor(null); return; }
    const controller = new AbortController();
    readingChat.current = controller;
    void chatRequest<ChatRoster>(boot.id, 'participants', {}, controller.signal).then(async (next) => {
      if (controller.signal.aborted) return;
      setRoster(next);
      const history = await chatRequest<{ items: ChatMessage[] }>(boot.id, 'history', {}, controller.signal);
      if (!controller.signal.aborted) {
        setChat(history.items);
        setChatLoadedFor(boot.id);
      }
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      setChatLoadedFor(null);
      if (error instanceof DirectedChatError && [401, 403, 404].includes(error.status)) { setRoster(null); setChat([]); return; }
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
    // or an invisible/offline tab; polling never delivers or acknowledges a message.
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
  const pendingCount = chatEnabled ? chat.filter((message) =>
    message.receipts.some((r) => r.recipient_id === roster.self && !r.ack_at)).length : 0;
  const statusId = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  /** The picker's Hand over, for the Enter key in the box. */
  const handOverNow = useRef<(() => void) | null>(null);
  const log = useRef<HTMLOListElement>(null);
  // Counted as claude.ai's Ask box counts it: the trimmed text in UTF-8 bytes. A longer draft stays here to edit.
  const trimmed = text.trim();
  const tooLong = utf8Bytes(trimmed) > MAX_ASK_BYTES;
  const { directed, destinations } = directedRoute(trimmed, roster, { available: directedAvailable, held, replying: replyTo !== null });
  const canSend = !busy && trimmed !== '' && !tooLong && (!directed || !!destinations?.length);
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
  useEffect(() => {
    log.current?.lastElementChild?.scrollIntoView({ block: 'end' });
  }, [sent.length, lastReply]);

  const submit = async (): Promise<void> => {
    if (!canSend || draft.getState().busy) return;
    draft.setState({ busy: true });
    try {
      if (directed && destinations?.length) {
        const signature = JSON.stringify([boot.id, trimmed, destinations, replyTo?.id]);
        const out = await chatRequest<{ status: string }>(boot.id, 'send', {
          to: destinations, text: trimmed, request_id: requestKey(draft, signature), ...(replyTo ? { reply_to: replyTo.id } : {}),
        });
        if (out.status !== 'stored') throw new Error('Unconfirmed send');
        setChatStatus('Mensagem gravada. A entrega depende da confirmação do destinatário.');
        clearDraft(draft); setReload((n) => n + 1);
      } else if (await ask(text, agent)) setText('');
    } catch {
      setChatStatus('Envio não confirmado. Tente novamente sem mudar o texto para evitar duplicação.');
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
        <h2>{t('ask')}</h2>
        <IconButton label={t('hideAsk')} icon={<X className="size-4" />} size="lg" onClick={() => showAsk(false)} />
      </div>
      <p className="chat-note">
        <StatusDot state={ownerStatus} className="mr-1.5" />
        <span className="text-fg">{state}</span>
        {note ? <> · {note}</> : null}
      </p>
      <div className="chat-body">
        {takesOver ? <TakeOverPrompt choices={choices} /> : null}
        {/* Outside the list: it is no message. */}
        {chatEmpty ? <p className="chat-state">{t('chatEmpty')}</p> : null}
        <ol ref={log} className="chat-list">
          {sent.map((message, index) => (
            <Fragment key={message.id ?? `${message.at}-${index}`}>
              <MessageCard said={`${t('youAlone')} · ${ago(message.at)} · ${t(deliveryKey(message, !!cloudAgent))}`}>
                <div className="whitespace-pre-wrap break-words">{message.text}</div>
              </MessageCard>
              {message.reply ? (
                <MessageCard data-testid="ask-reply" said={`${agent}${message.repliedAt ? ` · ${ago(message.repliedAt)}` : ''}`}>
                  <AskReplyBody text={message.reply} artifactId={boot.id} />
                </MessageCard>
              ) : null}
            </Fragment>
          ))}
        </ol>
        {directedAvailable ? <ChatParticipants key={boot.id} artifactId={boot.id} onChanged={() => setReload((n) => n + 1)} /> : null}
        {showsDirectedChat(directedAvailable, roster) ? <div className="mt-3 border-t border-line pt-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => setReload((n) => n + 1)}>Atualizar mensagens dirigidas</Button>
            <span role="status" aria-live="polite" aria-atomic="true" className="text-xs text-fg-muted">
              {pendingCount > 0 ? (pendingCount === 1 ? '1 mensagem aguardando confirmação' : pendingCount + ' mensagens aguardando confirmação') : ''}
            </span>
          </div>
          <ol aria-label="Mensagens dirigidas neste artefato" className="chat-list pt-2.5">
            {chat.map((message) => {
              const self = message.sender_id === roster.self;
              const from = roster.participants.find((p) => p.id === message.sender_id);
              return <MessageCard key={message.id} said={<>{message.sender_label ?? from?.label ?? 'Participante'} · {ago(message.sent_at)}{message.reply_to ? ' · Resposta' : ''}</>}>
                <div className="whitespace-pre-wrap break-words">{message.text}</div>
                {self ? <span className="text-xs text-fg-muted">{message.receipts.filter((r) => r.ack_at).length}/{message.receipts.length} confirmaram</span> : null}
                {!self && from ? <Button size="sm" disabled={busy} onClick={() => startReply(message)}>Responder</Button> : null}
                {!self && message.receipts.some((r) => r.recipient_id === roster.self && !r.ack_at) ?
                  <Button size="sm" onClick={() => void chatRequest(boot.id, 'ack', { message_id: message.id })
                    .then(() => setReload((n) => n + 1)).catch(() => setChatStatus('Não foi possível confirmar o recebimento.'))}>Confirmar recebimento</Button> : null}
              </MessageCard>;
            })}
          </ol>
        </div> : null}
      </div>
      <div className="chat-foot">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
        >
          {replyTo ? <div className="mb-1 text-xs">Respondendo a uma mensagem <Button size="sm" type="button" onClick={() => { setReplyTo(null); input.current?.focus(); }}>Sair da resposta encadeada</Button></div> : null}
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
            {suggestions.length ? <ul aria-label="Sugestões de menção" className="m-0 max-h-32 list-none overflow-y-auto p-1">
              {suggestions.map((p, i) => <li key={p.id}><Button size="sm" type="button" id={statusId + '-mention-' + i}
                onClick={() => choosePerson(p)} onKeyDown={(event) => {
                  if (event.key === 'Escape') { event.preventDefault(); setMenu(false); input.current?.focus(); return; }
                  const next = nextMentionFocus(event.key, i, suggestions.length);
                  if (next === null) return;
                  event.preventDefault();
                  if (next < 0) input.current?.focus();
                  else document.getElementById(statusId + '-mention-' + next)?.focus();
                }}>
                @{p.alias} · {p.label}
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
