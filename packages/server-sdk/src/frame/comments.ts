/**
 * Comment threads of a frame artifact, in the shared `comments.json` format
 * (version 1) the other Open Artifacts types write:
 * `{version: 1, threads: [{id: 'c_…', anchor, label, detail?, location, status, agent?, createdAt, updatedAt,
 * resolvedAt?, messages: [{id: 'm_…', author: {kind, name}, text, at, editedAt?, to?, reactions?, assignee?}]}]}`.
 *
 * An original page anchors a comment with its own object; it is kept whole
 * under `location.custom` and `anchor` is its stable JSON text, so the page
 * gets back exactly what it gave. Writes take `comments.json.lock` (O_EXCL)
 * and replace the file through a dot temp file; the file exists only once
 * there is a thread. A store whose process is the only writer of the folder
 * (`lock: 'process'`, a host's own storage) locks within the process instead,
 * never waits on a file, and removes a lock file a crash left behind.
 */

import { findCommentThread } from '@openartifactsai/protocol';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { FrameError, LINK_GUARD, type PathGuard } from './files.ts';
import { lockedWrite, replaceFile, type FileLock } from './locked-file.ts';
import type { Author, CommentMessage, ThreadAgentState, Thread } from './page-values.ts';

export type { Author, MessageReaction, CommentMessage, ThreadAgentState, Thread } from './page-values.ts';

export const COMMENTS_FILE = 'comments.json';
export const TEXT_MAX = 10_000;

export const AGENT_AUTHOR: Readonly<Author> = Object.freeze({ kind: 'agent', name: 'agent' });

/** At most this many recipients on a message: the 32 people a comment may name, and the agent. */
const TO_MAX = 33;
/** The longest emoji a reaction may be (a sequence with modifiers). */
const EMOJI_MAX = 32;

interface CommentsDoc {
  version: 1;
  threads: Thread[];
}

/** How a {@link CommentStore} keeps two writes apart ({@link FileLock}). */
export type CommentLock = FileLock;

const newId = (prefix: string): string => `${prefix}${randomBytes(5).toString('hex')}`;
const now = (): string => new Date().toISOString();

/** What a checked {@link CommentStore.move} compares: the anchor the mover saw, who moves it, and whether they own the artifact. */
export interface CommentMoveCheck {
  from: string;
  by: Author;
  owner: boolean;
}

export class CommentStore {
  readonly root: string;
  readonly file: string;

  readonly lock: CommentLock;
  private readonly guard: PathGuard;

  /** `guard`: how it keeps inside the artifact folder (default {@link LINK_GUARD}: links followed). */
  constructor(root: string, options: { lock?: CommentLock; guard?: PathGuard } = {}) {
    this.root = root;
    this.file = join(root, COMMENTS_FILE);
    this.lock = options.lock ?? 'file';
    this.guard = options.guard ?? LINK_GUARD;
    // The only writer: a lock file here was left by a write that never finished (a crash), and nobody holds it.
    if (this.lock === 'process') rmSync(`${this.file}.lock`, { force: true });
  }

  /** The file's text as it is on disk (history compares it); throws when there is none or it leads out of the folder. */
  readText(): string {
    if (!this.guard.inside(this.root, this.file)) throw new FrameError('read_only_path', `${COMMENTS_FILE} leads out of the artifact folder (a link).`, 403);
    return readFileSync(this.file, 'utf8');
  }

  load(): CommentsDoc {
    try {
      // A comments.json that is a link to a file outside the artifact folder is not read (and a write replaces the link).
      if (!this.guard.inside(this.root, this.file)) return { version: 1, threads: [] };
      const doc = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<CommentsDoc> | null;
      if (doc && Array.isArray(doc.threads)) return { ...doc, version: 1, threads: doc.threads };
    } catch {
      // none yet, or unreadable: an empty list
    }
    return { version: 1, threads: [] };
  }

  threads({ all = false }: { all?: boolean } = {}): Thread[] {
    const list = this.load().threads.filter((t) => all || t.status !== 'resolved');
    return list.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  }

  openCount(): number {
    return this.load().threads.filter((t) => t.status !== 'resolved').length;
  }

  find(doc: CommentsDoc, idOrPrefix: unknown): Thread {
    return findCommentThread(doc.threads, String(idOrPrefix ?? ''), (code, message, status) => new FrameError(code, message, status));
  }

  /** Runs `fn(doc)` under the lock and writes the result back. */
  mutate<T>(fn: (doc: CommentsDoc) => T): T {
    return lockedWrite(this.file, this.lock, () => {
      const doc = this.load();
      const out = fn(doc);
      if (doc.threads.length || existsSync(this.file)) replaceFile(this.root, COMMENTS_FILE, `${JSON.stringify({ version: 1, threads: doc.threads }, null, 2)}\n`);
      return out;
    });
  }

  create(input: { anchor?: unknown; label?: unknown; detail?: unknown; location?: unknown; text: unknown; to?: unknown; assignee?: unknown; author?: Author }): Thread {
    const body = checkText(input.text);
    const to = checkTo(input.to);
    const author = input.author ?? { ...AGENT_AUTHOR };
    const assignee = input.assignee === undefined || input.assignee === null ? undefined : checkAssignee(input.assignee, author);
    return this.mutate((doc) => {
      const at = now();
      const thread: Thread = {
        id: newId('c_'),
        anchor: typeof input.anchor === 'string' ? input.anchor : JSON.stringify(input.anchor ?? null),
        label: typeof input.label === 'string' && input.label ? input.label.slice(0, 200) : 'the page',
        ...(typeof input.detail === 'string' && input.detail ? { detail: input.detail.slice(0, 2000) } : {}),
        location: isObject(input.location) ? input.location : {},
        status: 'open',
        createdAt: at,
        updatedAt: at,
        messages: [{ id: newId('m_'), author, text: body, at, ...(to ? { to } : {}), ...(assignee !== undefined ? { assignee } : {}) }],
      };
      doc.threads.push(thread);
      return thread;
    });
  }

  addMessage(threadId: unknown, author: Author, text: unknown, { resolve = false, to, assignee }: { resolve?: boolean; to?: unknown; assignee?: unknown } = {}): { thread: Thread; message: CommentMessage } {
    const body = checkText(text);
    const recipients = checkTo(to);
    const assigns = assignee === undefined ? undefined : checkAssignee(assignee, author);
    return this.mutate((doc) => {
      const thread = this.find(doc, threadId);
      const at = now();
      const message: CommentMessage = { id: newId('m_'), author, text: body, at, ...(recipients ? { to: recipients } : {}), ...(assigns !== undefined ? { assignee: assigns } : {}) };
      thread.messages.push(message);
      thread.updatedAt = at;
      if (author.kind === 'agent') {
        if (thread.agent?.unaskedAt) message.joined = true;
        const { unaskedAt: _answered, ...agent } = thread.agent ?? { status: 'replied' as const };
        thread.agent = { ...agent, status: 'replied', repliedAt: at };
        if (resolve) setStatus(thread, 'resolved', at, author);
      } else if (thread.status === 'resolved') {
        setStatus(thread, 'open', at);
      }
      return { thread, message };
    });
  }

  /** Changes the text (and recipients, when given) of `author`'s own message. */
  editMessage(threadId: unknown, messageId: unknown, author: Author, text: unknown, to?: unknown): Thread {
    const body = checkText(text);
    const recipients = to === undefined ? undefined : checkTo(to);
    return this.mutate((doc) => {
      const thread = this.find(doc, threadId);
      const message = findMessage(thread, messageId);
      if (!sameAuthor(message.author, author)) throw new FrameError('forbidden', 'Only its author edits a comment.', 403);
      const at = now();
      message.text = body;
      message.editedAt = at;
      if (to !== undefined) {
        if (recipients) message.to = recipients;
        else delete message.to;
      }
      thread.updatedAt = at;
      return thread;
    });
  }

  /** Adds (`on`) or takes back `author`'s `emoji` on a message; adding one already there changes nothing. */
  react(threadId: unknown, messageId: unknown, author: Author, emoji: unknown, on: boolean): Thread {
    if (typeof emoji !== 'string' || !emoji.trim() || emoji.length > EMOJI_MAX) throw new FrameError('invalid_argument', 'A reaction is one emoji.');
    return this.mutate((doc) => {
      const thread = this.find(doc, threadId);
      const message = findMessage(thread, messageId);
      const reactions = message.reactions ?? [];
      const mine = reactions.findIndex((r) => r.emoji === emoji && sameAuthor(r.author, author));
      if (on && mine < 0) reactions.push({ emoji, author, at: now() });
      if (!on && mine >= 0) reactions.splice(mine, 1);
      if (reactions.length) message.reactions = reactions;
      else delete message.reactions;
      return thread;
    });
  }

  setResolved(threadId: unknown, resolved: boolean, by?: Author): Thread {
    return this.mutate((doc) => {
      const thread = this.find(doc, threadId);
      setStatus(thread, resolved ? 'resolved' : 'open', now(), by);
      return thread;
    });
  }

  /**
   * Re-anchors a thread. With `check` (a pin dragged in the page), the move is refused unless the one moving it
   * started the thread or owns the artifact (403), and unless the thread is still open at the anchor the page saw,
   * `check.from` (409 `comment_changed`): someone else moved, resolved or deleted it first.
   */
  move(threadId: unknown, anchor: unknown, location?: unknown, check?: CommentMoveCheck): Thread {
    return this.mutate((doc) => {
      const thread = this.find(doc, threadId);
      if (check) {
        const first = thread.messages[0];
        if (!check.owner && !(first && sameAuthor(first.author, check.by))) throw new FrameError('forbidden', 'Only the person who started this comment, or the owner, can move it.', 403);
        if (thread.anchor !== check.from || thread.status !== 'open') throw new FrameError('comment_changed', 'This comment changed before it could be moved.', 409);
      }
      thread.anchor = typeof anchor === 'string' ? anchor : JSON.stringify(anchor ?? null);
      if (isObject(location)) thread.location = location;
      thread.updatedAt = now();
      return thread;
    });
  }

  remove(threadId: unknown, messageId?: unknown): { deleted: 'message' | 'thread' } {
    return this.mutate((doc) => {
      const thread = this.find(doc, threadId);
      if (messageId) {
        thread.messages = thread.messages.filter((m) => m.id !== messageId);
        if (thread.messages.length) {
          thread.updatedAt = now();
          return { deleted: 'message' as const };
        }
      }
      doc.threads = doc.threads.filter((t) => t !== thread);
      return { deleted: 'thread' as const };
    });
  }

  markDelivered(threadId: unknown, via: string): Thread {
    return this.mutate((doc) => {
      const thread = this.find(doc, threadId);
      const at = now();
      thread.agent = { status: 'delivered', sentAt: thread.agent?.sentAt ?? at, deliveredAt: at, via };
      return thread;
    });
  }

  /**
   * Marks the thread sent to the agent. `unasked`: a reply that does not ask the agent, sent because it already took
   * part in the thread; only such a thread can be, and it keeps its status (nothing waits on the agent). One the agent
   * had answered remembers it (`unaskedAt`), so the agent's next reply there is marked `joined`.
   */
  markSent(threadId: unknown, { unasked = false }: { unasked?: boolean } = {}): Thread {
    return this.mutate((doc) => {
      const thread = this.find(doc, threadId);
      if (!unasked) {
        thread.agent = { status: 'pending', sentAt: now() };
        return thread;
      }
      if (!thread.agent && !thread.messages.some((m) => m.author?.kind === 'agent')) {
        throw new FrameError('invalid_argument', 'Only a thread the agent took part in is sent to it without asking it.');
      }
      const agent: ThreadAgentState = thread.agent ?? { status: 'replied' };
      thread.agent = agent.status === 'replied' ? { ...agent, unaskedAt: now() } : agent;
      return thread;
    });
  }
}

function setStatus(thread: Thread, status: Thread['status'], at: string, by?: Author): void {
  thread.status = status;
  thread.updatedAt = at;
  if (status === 'resolved') {
    thread.resolvedAt = at;
    if (by) thread.resolvedBy = { ...by };
    else delete thread.resolvedBy;
  } else {
    delete thread.resolvedAt;
    delete thread.resolvedBy;
  }
}

function findMessage(thread: Thread, messageId: unknown): CommentMessage {
  const message = thread.messages.find((m) => m.id === messageId);
  if (!message) throw new FrameError('not_found', `No message ${String(messageId)} in thread ${thread.id}.`, 404);
  return message;
}

const sameAuthor = (a: Author | undefined, b: Author): boolean => a?.kind === b.kind && a.name === b.name;

/** The recipients a message names: short non-empty strings, without repeats; none is `undefined`. */
function checkTo(to: unknown): string[] | undefined {
  if (to === undefined || to === null) return undefined;
  if (!Array.isArray(to) || to.length > TO_MAX || !to.every((name) => typeof name === 'string' && name && name.length <= 200)) {
    throw new FrameError('invalid_argument', `to is a list of at most ${TO_MAX} names.`);
  }
  const names = [...new Set(to as string[])];
  return names.length ? names : undefined;
}

/** Who a person's message assigns the thread to (`null`: no one). Only people assign, and only people are assigned. */
function checkAssignee(assignee: unknown, author: Author): string | null {
  if (author.kind === 'agent') throw new FrameError('invalid_argument', 'Only a person assigns a thread.');
  if (assignee === null) return null;
  if (typeof assignee !== 'string' || !assignee.trim() || assignee.length > 200 || assignee === AGENT_AUTHOR.name) {
    throw new FrameError('invalid_argument', 'assignee is the name of a person, or null.');
  }
  return assignee;
}

function checkText(text: unknown): string {
  if (typeof text !== 'string' || !text.trim()) throw new FrameError('invalid_argument', 'A comment needs text.');
  if (text.length > TEXT_MAX) throw new FrameError('invalid_argument', `A comment is at most ${TEXT_MAX} characters.`);
  return text;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** What the agent reads of a thread. */
export function agentView(thread: Thread, n?: number): Record<string, unknown> {
  return {
    id: thread.id,
    ...(n !== undefined ? { n } : {}),
    status: thread.status,
    ...(typeof thread.location?.file === 'string' ? { file: thread.location.file } : {}),
    where: thread.label,
    ...(thread.detail ? { detail: thread.detail } : {}),
    location: thread.location ?? {},
    anchor: thread.label,
    ...(thread.agent ? { agent: thread.agent } : {}),
    messages: thread.messages.map((m) => ({
      from: m.author?.kind ?? 'user',
      name: m.author?.name ?? '',
      text: m.text,
      at: m.at,
      ...(m.editedAt ? { editedAt: m.editedAt } : {}),
      ...(m.to?.length ? { to: m.to } : {}),
      ...(m.reactions?.length ? { reactions: m.reactions.map((r) => `${r.emoji} ${r.author.kind === 'agent' ? 'agent' : r.author.name}`) } : {}),
      ...(m.joined ? { joined: true } : {}),
      ...(m.assignee !== undefined ? { assignee: m.assignee } : {}),
    })),
  };
}
