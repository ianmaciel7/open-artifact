/**
 * Who owns an artifact when sessions come and go. An artifact has one owner session; comments and requests wake only
 * it. Two things move it without an `adopt`:
 *
 * 1. **A wake answer that names another session** (`handOver`): the owner's adapter answered `wake.deliver` with
 *    `{ status, session }` (a thread that ended handed the message to its coordinator). That session, of the same
 *    harness, owns the artifact from then on, so later comments go straight to it.
 * 2. **A write by another session of the same harness and workspace** (`Ownership.wrote`: files or rows written through
 *    the tools, a type action whose effect is `write`, or files an adapter saw the agent write), when the owner is gone:
 *    not attached through an adapter, not resumable (no adapter of its harness resumes sessions, and its profile does
 *    not say `caps.wake.resume`), and not seen by a hook, call or attach for {@link ownerGoneMs}. The writer then owns
 *    it. While the owner is still there, the writer's next tool result says, once, that the artifact belongs to another
 *    session and that `adopt` takes it over.
 *
 * Never across harnesses or workspaces: an artifact made in one harness stays with its session there until an agent
 * adopts it.
 *
 * An artifact with no owner (the person made it on the home page or opened its folder) goes to the first session that
 * writes it through the tools (the same writes as above), with a line in that write's result; there is no other
 * session to take it from. A caller that is not a session (no session id: the home page, a command line run by hand)
 * never becomes its owner this way. Whoever becomes its owner, by this, by `adopt` or by the person's
 * `artifacts.assign`, gets what was sent from it meanwhile (`WakeRouter.handOff`).
 */

import { actionKindOf, artifactIdOf, artifactUrl, type SessionRef, type ToolCallResult } from '@openartifactsai/protocol';
import { samePath } from './paths.ts';
import { sessionKeyOf, type ArtifactStore } from './store.ts';

/** The caller id of the daemon's own pages (the home page): never a session, never an owner. */
export const HOME_HARNESS = 'open-artifacts-home';

/** How long a session not seen counts as gone, ms: `$OPEN_ARTIFACTS_OWNER_GONE_MS`, else two hours. */
export function ownerGoneMs(): number {
  const fromEnv = Number(process.env.OPEN_ARTIFACTS_OWNER_GONE_MS);
  return Number.isFinite(fromEnv) && fromEnv >= 0 && process.env.OPEN_ARTIFACTS_OWNER_GONE_MS ? fromEnv : 2 * 60 * 60_000;
}

/** What ownership needs of the Harness hub. */
export interface OwnershipHub {
  statusOf(ref: SessionRef | null | undefined): { live: boolean };
  resumes(harness: string): boolean;
  seenAt(ref: SessionRef | null | undefined): number | null;
  workspaceOf(ref: SessionRef): string | null;
}

/** Options of {@link Ownership}. */
export interface OwnershipOptions {
  store: ArtifactStore;
  hub: () => OwnershipHub | null;
  log: (line: string) => void;
  /**
   * A session became the owner of an artifact by writing it (no session owned it, or its owner was gone): hands it
   * what waited meanwhile. `seen`: an adapter saw the write (`agent.wrote`), so no tool result carries those messages.
   */
  claimed?: (id: string, owner: SessionRef, seen: boolean) => void;
}

/**
 * Hands an artifact to `session` of `from`'s harness, after `from`'s adapter answered a wake with it. Returns the new
 * owner, or `null` when nothing changed (the artifact is gone, or its owner is no longer `from`).
 */
export function handOver(store: ArtifactStore, id: string, from: SessionRef, session: string, log: (line: string) => void): SessionRef | null {
  const record = store.get(id);
  if (!record?.owner || sessionKeyOf(record.owner) !== sessionKeyOf(from) || session === from.session) return null;
  const owner: SessionRef = { harness: from.harness, session, workspace: from.workspace ?? null };
  store.update(id, { owner });
  log(`owner of ${id}: ${sessionKeyOf(from)} -> ${sessionKeyOf(owner)} (the wake was handed over)`);
  return owner;
}

/** What a write by another session than the owner did. */
export interface WriteOutcome {
  /** The writer owns the artifact now. */
  moved: boolean;
  /** One line for the writer's next tool result, or `null`. */
  note: string | null;
}

/**
 * Moves ownership on writes (see the file comment). The writes that count: files with `Artifact publish`, rows with
 * `ArtifactData`, a type action whose effect is `write` (`Artifact call`, as Sheets and Docs are written), and files
 * an adapter saw the agent write (`agent.wrote`, as project-file types are written).
 */
export class Ownership {
  private readonly options: OwnershipOptions;
  /** `<artifact>|<writer key>` already told the artifact belongs to another session. */
  private readonly told = new Set<string>();
  /** Lines waiting for a session's next tool result, by session key. */
  private readonly notes = new Map<string, string[]>();

  constructor(options: OwnershipOptions) {
    this.options = options;
  }

  /** Whether `owner` can still be reached: attached, resumable, or seen lately. */
  present(owner: SessionRef): boolean {
    const hub = this.options.hub();
    if (!hub) return true;
    if (hub.statusOf(owner).live || hub.resumes(owner.harness)) return true;
    const seen = hub.seenAt(owner);
    return seen !== null && Date.now() - seen < ownerGoneMs();
  }

  /**
   * Whether writing would make `writer`, which does not own the artifact, its owner: nobody's, or its session is gone
   * and `writer` is of the same harness and workspace.
   */
  private free(owner: SessionRef | null | undefined, writer: SessionRef): boolean {
    if (!writer.session || writer.harness === HOME_HARNESS) return false;
    if (!owner || !sessionKeyOf(owner)) return true;
    const hub = this.options.hub();
    const ownerWorkspace = owner.workspace ?? hub?.workspaceOf(owner) ?? null;
    const writerWorkspace = writer.workspace ?? hub?.workspaceOf(writer) ?? null;
    return writer.harness === owner.harness && !!ownerWorkspace && !!writerWorkspace && samePath(ownerWorkspace, writerWorkspace) && !this.present(owner);
  }

  /**
   * Whether what waits in an artifact of `owner` may be shown to `reader`, another session: only once it is free for
   * it, and `owner` was seen before. A session no hook or attach ever reported may well be there still.
   */
  leftFor(owner: SessionRef | null | undefined, reader: SessionRef): boolean {
    return this.free(owner, reader) && (!owner || !sessionKeyOf(owner) || (this.options.hub()?.seenAt(owner) ?? null) !== null);
  }

  /**
   * The session `writer` wrote artifact `id`: moves it to the writer when its owner is gone, else says (once) whose it
   * is. The line waits for the writer's next tool result ({@link afterTool}).
   */
  wrote(id: string, writer: SessionRef, seen = false): WriteOutcome {
    const outcome = this.judge(id, writer, seen);
    const key = sessionKeyOf(writer);
    if (outcome.note && key) this.notes.set(key, [...(this.notes.get(key) ?? []), outcome.note]);
    return outcome;
  }

  private judge(id: string, writer: SessionRef, seen: boolean): WriteOutcome {
    const none: WriteOutcome = { moved: false, note: null };
    const record = this.options.store.get(id);
    const owner = record?.owner;
    const writerKey = sessionKeyOf(writer);
    if (!record || !writerKey) return none;
    const hub = this.options.hub();
    if (!owner || !sessionKeyOf(owner)) {
      // Nobody's: the writing session takes it. Not a caller that is no session.
      if (!writer.session || !this.free(owner, writer)) return none;
      const next: SessionRef = { harness: writer.harness, session: writer.session, workspace: writer.workspace ?? hub?.workspaceOf(writer) ?? null };
      this.options.store.update(id, { owner: next });
      this.options.log(`owner of ${id}: nobody -> ${writerKey} (it wrote it)`);
      this.options.claimed?.(id, next, seen);
      return { moved: true, note: `${artifactUrl(id)} had no owner session, so it is yours now: comments on it come to this session.` };
    }
    if (sessionKeyOf(owner) === writerKey) return none;
    if (writer.session && this.free(owner, writer)) {
      const next: SessionRef = { harness: writer.harness, session: writer.session, workspace: writer.workspace ?? hub?.workspaceOf(writer) ?? null };
      this.options.store.update(id, { owner: next });
      this.options.log(`owner of ${id}: ${sessionKeyOf(owner)} -> ${writerKey} (its session is gone; another one of ${writer.harness} wrote it)`);
      this.options.claimed?.(id, next, seen);
      return { moved: true, note: `Its earlier session is gone, so ${artifactUrl(id)} is yours now: comments on it come to this session.` };
    }
    const toldKey = `${id}|${writerKey}`;
    if (this.told.has(toldKey)) return none;
    this.told.add(toldKey);
    return {
      moved: false,
      note: `${artifactUrl(id)} belongs to another session (${sessionKeyOf(owner)}): comments on it go there. To take it over, call Artifact {action: "adopt", url: "${artifactUrl(id)}"}.`,
    };
  }

  /**
   * After a tool call: when it wrote files with `Artifact publish` or rows with `ArtifactData`, applies {@link wrote};
   * then adds every line waiting for the caller (from those, a write action, or `agent.wrote`) to the result's `notes`.
   */
  afterTool(name: string, args: Record<string, unknown>, caller: SessionRef, result: ToolCallResult): ToolCallResult {
    if (!result || typeof result !== 'object') return result;
    if (!('error' in result && result.error)) {
      const action = typeof args.action === 'string' ? args.action : name === 'Artifact' ? 'publish' : '';
      const wroteFiles = name === 'Artifact' && action === 'publish' && typeof args.url === 'string' && Array.isArray(result.written);
      const wroteRows = name === 'ArtifactData' && actionKindOf('ArtifactData', action) === 'write';
      const id = wroteFiles || wroteRows ? artifactIdOf(String((result.url as string | undefined) ?? args.url ?? '')) : null;
      if (id) this.wrote(id, caller);
    }
    const key = sessionKeyOf(caller);
    const waiting = key ? this.notes.get(key) : undefined;
    if (!key || !waiting?.length) return result;
    this.notes.delete(key);
    const notes = Array.isArray(result.notes) ? result.notes : [];
    return { ...result, notes: [...notes, ...waiting] };
  }
}
