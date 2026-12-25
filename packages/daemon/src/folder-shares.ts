/**
 * Library folders shared from this computer to sites (protocol `folder-shares.ts`), their sources and suggestions,
 * and what moving and deleting do to what is shared.
 *
 * A share covers the folder's whole tree but what it excludes (`folderShareContent`). To a share service it goes as
 * snapshots: each artifact not on the service yet is uploaded as a share with no page of its own
 * (`visibility: 'folder'`), those shared there already are used as they are, then the tree goes (`/folders`). An
 * artifact's one snapshot stays its record's `share`: an artifact of a shared folder is that share, so updating it,
 * its automatic updates and stopping it work as for any snapshot. To a live site the folder goes as a folder of the
 * person's tree there (`link.folders`): its artifacts not live there yet are published first. Each send records what
 * it had (`FolderShare.members`, `FolderShare.sent`), so a client is told when the shared copy is behind and how many
 * artifacts wait, not sent (`FolderSiteShare.behind`, `unsent`).
 *
 * Who sends what:
 *
 * - `folders.share` (the person's) sends the whole tree, uploading or publishing every artifact not there yet.
 * - With a share's `auto` on (the person's), what the person changes (a name, a description, a home page, an
 *   artifact moved in or out, a new revision) goes by itself a while later, uploading nothing new but what a source
 *   filed by itself (`follow: 'auto'`) and what the person moved in with `publish: true`.
 * - What an agent does only changes this computer's library: what it files in a shared folder waits, not sent.
 * - Moving something out of a shared folder (the person's, confirmed) takes it off the site at once; an artifact in the
 *   trash leaves every shared copy at once and comes back when it is restored.
 *
 * Inside an agent's session (the caller's word, `X-Open-Artifacts-Agent`) sharing, `follow: 'auto'` and a share's
 * `auto` are refused: they are the person's. Each send's progress goes to the daemon's pages as `folders/progress`; a
 * change of a folder comes as `folders/changed` from the folder store.
 */

import { createHash } from 'node:crypto';
import { isAbsolute, relative, resolve } from 'node:path';
import {
  FOLDER_ERRORS,
  OpenArtifactsError,
  WEB_FOLDER_LIMITS,
  WEB_SHARE_DISABLED,
  artifactIdOf,
  artifactSharesOver,
  folderMoveShares,
  folderSentBehind,
  folderSentOf,
  folderShareContent,
  folderSharesOver,
  folderSubtreeHas,
  folderSuggested,
  folderSyncModesOf,
  type ArtifactRecord,
  type ArtifactWebShare,
  type FolderArtifactNode,
  type FolderGeneralAccess,
  type FolderLeftOutCode,
  type FolderMovePreview,
  type FolderMovePreviewSite,
  type FolderProgressEvent,
  type FolderRecord,
  type FolderShare,
  type FolderShareContent,
  type FolderShareEnded,
  type FolderShareFacts,
  type FolderShareFailure,
  type FolderShareProgress,
  type FolderShareRequest,
  type FolderShareSite,
  type FolderShareStatus,
  type FolderShareView,
  type FolderSiteShare,
  type FolderSource,
  type FolderSuggestion,
  type FolderView,
  type LinkFolderPut,
  type ShareRole,
  type SyncMode,
  type WebFolder,
  type WebFolderCreate,
  type WebShareErrorDetail,
} from '@openartifactsai/protocol';
import type { FolderStore } from './folders.ts';
import type { LinkHub } from './link.ts';
import { projectMatcher } from './project.ts';
import type { SiteEntry, SiteRegistry } from './sites.ts';
import type { ArtifactStore } from './store.ts';
import type { SharedFolderAt, WebShareHub } from './web-share.ts';
import type { WebShareClient } from './web-share-client.ts';

/** Options of {@link FolderShares}. */
export interface FolderSharesOptions {
  store: ArtifactStore;
  folders: FolderStore;
  sites: SiteRegistry;
  webShare: WebShareHub;
  /** These artifacts' sharing changed (lists are told). */
  changed: (ids: string[]) => void;
  log: (line: string) => void;
  /** Ms after the person's change before a share with automatic updates sends it. Default 30 s. */
  autoDelayMs?: number;
  /** The Link: folders shared to live sites, and publishing their artifacts there. Without it no site takes them live. */
  link?: Pick<LinkHub, 'publish' | 'foldersClient' | 'folderAccess' | 'hello' | 'forgetHello' | 'remotes'>;
  /** Ms the share routes wait for a live site's answer about a folder's sharing before answering without it. Default 1.5 s. */
  liveWaitMs?: number;
  /** Tells the daemon's pages how a send of a folder stands. */
  emit?: (event: FolderProgressEvent) => void;
}

/** Who asks: the person (or a client of theirs), or a caller inside an agent's session. */
export interface FolderCaller {
  agent: boolean;
}

/** What a share route works with: the site, and which way the folder is (or will be) shared there. */
interface Target {
  entry: SiteEntry;
  sync: SyncMode;
}

/** One artifact or subfolder left out of a send, and why. */
interface Skipped {
  item: string;
  kind: 'artifact' | 'folder';
  code: FolderLeftOutCode;
  message: string;
}

/** What a send to a site would do with the artifacts of the folder's tree. */
interface Plan {
  content: FolderShareContent;
  /** On the site already: used as they are. */
  reused: string[];
  /** To upload (`snapshot`) or publish (`live`). */
  sends: ArtifactRecord[];
  skipped: Skipped[];
}

/** How a send goes: which artifacts it may put up, and the share's settings. */
interface SendOptions {
  allowCopy: boolean;
  auto: boolean;
  /** `snapshot`: a new revision of each artifact on the site whose copy there is behind. */
  update: boolean;
  /** A send nobody asked for just now (automatic updates, a restored artifact): said so in the log. */
  automatic: boolean;
  /**
   * The artifacts not on the site yet it may put up: `null`, every one (the person's `folders.share`); otherwise only
   * these, and the tree lists only them and what the last send had.
   */
  extra: Set<string> | null;
  /** `live`, a first share: its general access, and the role its link gives. */
  access?: FolderGeneralAccess;
  role?: ShareRole;
}

/** Waits up to `ms` for `work`; `undefined` when it has not answered by then. */
async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<undefined>((done) => (timer = setTimeout(() => done(undefined), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

const ACCESS: readonly FolderGeneralAccess[] = ['restricted', 'link'];
const ROLES: readonly ShareRole[] = ['viewer', 'commenter', 'editor'];

const message = (error: unknown): string => (error as Error)?.message ?? String(error);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const now = (): string => new Date().toISOString();
const asError = (error: unknown): OpenArtifactsError => (error instanceof OpenArtifactsError ? error : new OpenArtifactsError((error as OpenArtifactsError)?.code ?? 'error', message(error)));

const notGranted = (what: string): OpenArtifactsError =>
  new OpenArtifactsError('not_granted', `${what} is for the person to decide: they run open-artifacts folder in their own terminal, or use the Library.`, { status: 403 });

const notFolder = (id: unknown): OpenArtifactsError => new OpenArtifactsError(FOLDER_ERRORS.notFound, `No folder ${JSON.stringify(id)}.`, { status: 404, fix: 'open-artifacts folder list shows the folders.' });

/**
 * Whether an artifact belongs to a source: a project's or one session's. For a project source, an explicit
 * `record.project` is authoritative, wherever the files are (matching `Tools.projectScope`); only records without
 * one fall back to physical folder location.
 */
export function sourceMatcher(source: FolderSource): (record: ArtifactRecord) => boolean {
  if (source.kind === 'project') {
    const same = projectMatcher(source.project);
    const inside = (root: string): boolean => {
      const rel = relative(resolve(source.project), resolve(root));
      return rel === '' || (!!rel && !/^\.\.(?:[/\\]|$)/.test(rel) && !isAbsolute(rel));
    };
    return (record) => (record.project == null ? inside(record.root) : same(record.project));
  }
  const is = (ref: { harness?: string; session?: string | null } | null | undefined): boolean => !!ref && ref.harness === source.harness && ref.session === source.session;
  return (record) => is(record.createdBy) || is(record.owner);
}

/** A source a request names, checked: a project's folder is absolute. */
export function checkedSource(raw: unknown): FolderSource | undefined {
  if (raw === undefined || raw === null) return undefined;
  const bad = (): OpenArtifactsError => new OpenArtifactsError('invalid_argument', 'source: { kind: "project", project } or { kind: "session", harness, session }.');
  if (!isRecord(raw)) throw bad();
  if (raw.kind === 'project' && typeof raw.project === 'string' && raw.project.trim()) {
    if (!isAbsolute(raw.project)) throw new OpenArtifactsError('invalid_argument', 'source.project: an absolute folder.');
    return { kind: 'project', project: resolve(raw.project) };
  }
  if (raw.kind === 'session' && typeof raw.harness === 'string' && raw.harness && typeof raw.session === 'string' && raw.session) {
    return { kind: 'session', harness: raw.harness, session: raw.session };
  }
  throw bad();
}

/** Library folders shared to sites, their sources, and what moves do to what is shared. */
export class FolderShares {
  private readonly o: FolderSharesOptions;
  /** By folder, by site: the send under way or last ended. */
  private readonly progress = new Map<string, Record<string, FolderShareProgress>>();
  /** Sends under way, by `<folder> <site>`. */
  private readonly running = new Map<string, Promise<unknown>>();
  /** Automatic sends waiting, by `<folder> <site>`, and the artifacts each may put up. */
  private readonly timers = new Map<string, { timer: ReturnType<typeof setTimeout>; extra: Set<string> }>();
  /** Sends asking the service about the artifacts they left out when it took them down, by `<folder> <site>`: how many. */
  private readonly rechecking = new Map<string, number>();
  private closed = false;

  constructor(options: FolderSharesOptions) {
    this.o = options;
  }

  close(): void {
    this.closed = true;
    for (const { timer } of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  /** Whether a send is under way. */
  busy(): boolean {
    return this.running.size > 0;
  }

  // ---- reading -----------------------------------------------------------------------------------------------------

  /** The folder of an id; throws `not_found`. */
  require(id: unknown): FolderRecord {
    const found = typeof id === 'string' ? this.o.folders.get(id) : null;
    if (!found) throw notFolder(id);
    return found;
  }

  private nodes(): FolderArtifactNode[] {
    return this.o.folders.artifactNodes();
  }

  /** What the folder's share on `site` takes (its exclusions), or the whole tree (`site` unset). */
  private contentOf(record: FolderRecord, site?: string, all = this.o.folders.list(), artifacts = this.nodes()): FolderShareContent {
    return folderShareContent(all, artifacts, record.id, site);
  }

  /** The source's artifacts, oldest first. */
  private sourceArtifacts(source: FolderSource): ArtifactRecord[] {
    const matches = sourceMatcher(source);
    return this.o.store
      .list()
      .filter(matches)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /** The ids suggested for a folder, oldest first. */
  private suggestedIds(record: FolderRecord, all: readonly FolderRecord[] = this.o.folders.list()): string[] {
    if (!record.source) return [];
    const nodes = this.sourceArtifacts(record.source).map((a) => ({ id: a.id, folderId: a.folderId ?? null }));
    return folderSuggested(all, record, nodes);
  }

  /** Whether some site this computer may share to takes folders: what `share` in a folder's `can` says. */
  private canShare(): boolean {
    if (!this.o.sites.sharing().enabled) return false;
    return this.o.sites.entries().some((entry) => {
      if (!entry.enabled || !entry.url) return false;
      const modes = folderSyncModesOf(this.o.sites.caps(entry));
      return modes.includes('snapshot') || (modes.includes('live') && !!this.o.link && !!entry.remote);
    });
  }

  /** The members the last send had that still stand: an artifact of a snapshot share keeps that share. */
  private standing(share: FolderShare): Record<string, string> {
    if (share.sync === 'live') return share.members;
    const out: Record<string, string> = {};
    for (const [artifact, key] of Object.entries(share.members)) {
      const record = this.o.store.get(artifact);
      if (!record || record.share?.id === key) out[artifact] = key;
    }
    return out;
  }

  /** A folder's share on a site as a client sees it: without `sent`, with whether it is behind and what waits. */
  private siteShare(record: FolderRecord, site: string, share: FolderShare, all: readonly FolderRecord[], artifacts: readonly FolderArtifactNode[]): FolderSiteShare {
    const { sent, ...rest } = share;
    const content = folderShareContent(all, artifacts, record.id, site);
    const members = this.standing(share);
    const { sent: now_, unsent } = folderSentOf(record, content, members);
    const list = folderSentBehind(sent, now_);
    const changed: string[] = [];
    if (share.sync !== 'live') {
      const inside = new Set(content.artifacts.map((a) => a.id));
      for (const artifact of Object.keys(members)) {
        if (!inside.has(artifact) || !this.o.store.get(artifact)) continue;
        try {
          if (this.o.webShare.status(artifact).behind) changed.push(artifact);
        } catch {
          /* gone meanwhile */
        }
      }
    }
    const behind = list || changed.length > 0;
    return { ...rest, ...(behind ? { behind: true, behindBy: { list, members: changed } } : {}), unsent: unsent.length };
  }

  /** What sharing adds to a folder's view: `share` in `can`, the suggestions, its shares (`FolderStore.extend`). */
  extendView(view: FolderView, record: FolderRecord, all: readonly FolderRecord[], artifacts: readonly FolderArtifactNode[]): FolderView {
    const out: FolderView = { ...view };
    if (this.canShare()) out.can = [...view.can, 'share'];
    if (record.source) out.suggested = this.suggestedIds(record, all).length;
    const shares = record.shares ?? {};
    if (Object.keys(shares).length) {
      out.shares = {};
      for (const [site, share] of Object.entries(shares)) out.shares[site] = this.siteShare(record, site, share, all, artifacts);
    }
    return out;
  }

  /**
   * The folders shared as snapshots on a site that take the artifact as it is shared there now, nearest first, each
   * with its address inside the folder (`ShareTarget`).
   */
  memberOf(id: string, site: string): Array<{ id: string; name: string; url: string }> {
    const record = this.o.store.get(id);
    if (!record?.share) return [];
    const all = this.o.folders.list();
    const out: Array<{ id: string; name: string; url: string }> = [];
    for (const over of artifactSharesOver(all, { id, folderId: record.folderId ?? null })) {
      if (over.site !== site) continue;
      const share = all.find((f) => f.id === over.id)?.shares?.[site];
      if (!share || share.sync === 'live') continue;
      const key = share.members[id];
      if (key && key === record.share.id) out.push({ id: over.id, name: over.name, url: `${share.url}/${key}` });
    }
    return out;
  }

  /** The folders shared on a site whose share takes the artifact, nearest first (`ShareTarget.folders`). */
  foldersOf(record: ArtifactRecord, site: string): Array<{ id: string; name: string }> {
    return artifactSharesOver(this.o.folders.list(), { id: record.id, folderId: record.folderId ?? null })
      .filter((over) => over.site === site)
      .map(({ id, name }) => ({ id, name }));
  }

  /** `GET folders.suggestions?id=`. */
  suggestions(rawId: unknown): { id: string; suggestions: FolderSuggestion[] } {
    const record = this.require(rawId);
    const suggestions: FolderSuggestion[] = [];
    for (const id of this.suggestedIds(record)) {
      const artifact = this.o.store.get(id);
      if (artifact) suggestions.push({ id, title: artifact.title, type: artifact.type, updatedAt: artifact.updatedAt, source: record.source!.kind });
    }
    return { id: record.id, suggestions };
  }

  /** `POST folders.suggestions.dismiss`: these are not suggested again. */
  dismiss(body: Record<string, unknown>): { id: string; suggestions: FolderSuggestion[] } {
    const record = this.require(body.id);
    if (!Array.isArray(body.artifacts)) throw new OpenArtifactsError('invalid_argument', 'artifacts: a list of artifact ids.');
    const ids = body.artifacts.map((one) => artifactIdOf(one) ?? String(one));
    this.o.folders.patch(record.id, (r) => {
      const dismissed = r.dismissed ?? [];
      const before = dismissed.length;
      for (const id of ids) if (!dismissed.includes(id)) dismissed.push(id);
      if (dismissed.length === before) return false;
      r.dismissed = dismissed;
    });
    return this.suggestions(record.id);
  }

  // ---- making and changing -------------------------------------------------------------------------------------------

  /** `follow` of a request: `auto` is the person's. */
  checkFollow(raw: unknown, caller: FolderCaller): void {
    if (raw === 'auto' && caller.agent) throw notGranted('Letting a folder file new artifacts of its source by itself (follow auto)');
  }

  /**
   * After `folders.create`: the artifacts named, or (none named, with a source) every artifact of the source in no
   * folder yet, are filed in it. Artifacts named that are not there are refused before the folder is made (by
   * {@link artifactsToFile}).
   */
  fileInto(folderId: string, ids: readonly string[]): void {
    for (const id of ids) this.o.folders.moveArtifact(id, folderId);
  }

  /** The artifacts `folders.create` files in the new folder, checked before it is made. */
  artifactsToFile(raw: unknown, source: FolderSource | undefined): string[] {
    if (raw === undefined || raw === null) {
      if (!source) return [];
      const ids = new Set(this.o.folders.list().map((f) => f.id));
      return this.sourceArtifacts(source)
        .filter((a) => !(a.folderId && ids.has(a.folderId)))
        .map((a) => a.id);
    }
    if (!Array.isArray(raw)) throw new OpenArtifactsError('invalid_argument', 'artifacts: a list of artifact ids.');
    const out: string[] = [];
    for (const one of raw) {
      const id = this.o.store.require(one).id;
      if (!out.includes(id)) out.push(id);
    }
    return out;
  }

  /**
   * The person changed something the folders' shared copies show (`ids`: the folders it changed, or that an artifact
   * moved in or out of): each share that takes one of them, with automatic updates on, whose copy is now behind, is
   * sent it a while later. An agent's change is never sent.
   */
  personChanged(ids: ReadonlyArray<string | null>, caller: FolderCaller, skip: ReadonlySet<string> = new Set()): void {
    if (caller.agent) return;
    const all = this.o.folders.list();
    const artifacts = this.nodes();
    const seen = new Set<string>(skip);
    for (const id of ids) {
      if (id === null) continue;
      for (const over of folderSharesOver(all, id)) {
        const key = `${over.id} ${over.site}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const folder = all.find((f) => f.id === over.id);
        const share = folder?.shares?.[over.site];
        if (!folder || !share?.auto) continue;
        const { sent } = folderSentOf(folder, folderShareContent(all, artifacts, folder.id, over.site), this.standing(share));
        if (folderSentBehind(share.sent, sent)) this.later(folder.id, over.site);
      }
    }
  }

  // ---- following a source --------------------------------------------------------------------------------------------

  /**
   * A new artifact: the first folder (oldest first) that follows its source with `auto` files it, when it is in no
   * folder yet (an `audit:` line), and where that folder is shared with automatic updates it is sent there a while
   * later. A folder that suggests sees a new suggestion.
   */
  created(record: ArtifactRecord): void {
    let all: FolderRecord[];
    try {
      all = this.o.folders.list();
    } catch {
      return;
    }
    if (record.folderId && all.some((f) => f.id === record.folderId)) return;
    const following = all.filter((f) => f.source && (f.follow ?? 'suggest') !== 'off' && !(f.dismissed ?? []).includes(record.id)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    let told = false;
    for (const folder of following) {
      if (!sourceMatcher(folder.source!)(record)) continue;
      if ((folder.follow ?? 'suggest') === 'suggest') {
        told = true;
        continue;
      }
      try {
        this.o.folders.moveArtifact(record.id, folder.id);
      } catch (error) {
        this.o.log(`folders: ${record.id} could not be filed in ${folder.id} by itself: ${message(error)}`);
        continue;
      }
      const from = folder.source!.kind === 'project' ? `the project ${folder.source!.project}` : `the session ${folder.source!.harness} ${folder.source!.session}`;
      this.o.log(`audit: filed ${record.id} in the folder ${folder.id} by itself (it follows ${from})`);
      const now_ = this.o.folders.list();
      for (const over of artifactSharesOver(now_, { id: record.id, folderId: folder.id })) {
        if (now_.find((f) => f.id === over.id)?.shares?.[over.site]?.auto) this.later(over.id, over.site, [record.id]);
      }
      return;
    }
    if (told) this.o.folders.touch();
  }

  /**
   * Sends a folder to a site a while from now (once, however many changes come meanwhile), with automatic updates:
   * `extra` are artifacts it may put up besides those there.
   */
  private later(id: string, site: string, extra: readonly string[] = []): void {
    if (this.closed) return;
    const key = `${id} ${site}`;
    const waiting = this.timers.get(key);
    const all = new Set([...(waiting?.extra ?? []), ...extra]);
    if (waiting) clearTimeout(waiting.timer);
    const timer = setTimeout(() => {
      this.timers.delete(key);
      // Never shared anew by itself: only while it is still shared there with automatic updates.
      const kept = this.o.folders.get(id)?.shares?.[site];
      if (!kept?.auto) return;
      // A send under way: this change goes with the next one.
      if (this.running.has(key)) {
        this.later(id, site, [...all]);
        return;
      }
      this.push(id, site, all, 'by itself (automatic updates)');
    }, this.o.autoDelayMs ?? 30_000);
    timer.unref?.();
    this.timers.set(key, { timer, extra: all });
  }

  /** Sends a folder to a site in the background, putting up only `extra` besides what is there; a failure is in the progress. */
  private push(id: string, site: string, extra: ReadonlySet<string>, why: string): void {
    const before = this.progress.get(id)?.[site];
    this.o.log(`folders: sending ${id} to ${site} ${why}`);
    this.share({ id, site }, { automatic: true, extra: new Set(extra) }).catch((error) => {
      const failed = asError(error);
      this.o.log(`folders: sending ${id} to ${site} ${why} failed: ${failed.code}: ${failed.message}`);
      // Refused before anything was sent (sharing or the site turned off): said in the progress, as a failed send is.
      if (this.progress.get(id)?.[site] === before) {
        this.setProgress(id, site, { phase: 'failed', artifacts_done: 0, artifacts_total: 0, current: null, error: failed.message, code: failed.code, failures: [], at: now() });
      }
    });
  }

  // ---- moves -------------------------------------------------------------------------------------------------------

  /** The name of a site as the person sees it. */
  private siteName(site: string): string {
    const entry = this.o.sites.get(site);
    if (!entry) return site;
    try {
      return this.o.sites.view(entry).name || site;
    } catch {
      return site;
    }
  }

  /**
   * What moving `what` to `to` changes on the sites, as `folders.move` previews it on this computer: `null` when it
   * joins and leaves no shared folder.
   */
  movePreview(what: { kind: 'artifact'; id: string } | { kind: 'folder'; id: string }, to: string | null): FolderMovePreview | null {
    const all = this.o.folders.list();
    const subject =
      what.kind === 'artifact' ? { kind: 'artifact' as const, id: what.id, folderId: this.o.folders.liveId(this.o.store.get(what.id)?.folderId) } : { kind: 'folder' as const, id: what.id };
    const { gains, loses } = folderMoveShares(all, subject, to);
    if (!gains.length && !loses.length) return null;
    const shareOf = (over: FolderShareSite): FolderShare | undefined => all.find((f) => f.id === over.id)?.shares?.[over.site];
    const sites: FolderMovePreviewSite[] = [
      ...gains.map((over) => ({ site: over.site, name: this.siteName(over.site), url: shareOf(over)?.url ?? '' })),
      ...loses.map((over) => ({ site: over.site, name: this.siteName(over.site), url: shareOf(over)?.url ?? '', leaves: true as const })),
    ];
    // Who gains: a snapshot's link opens for anyone who has it; who may open a live one is the site's, not known here.
    const reach = (list: FolderShareSite[]) => ({ people: 0, link: list.some((over) => shareOf(over)?.sync !== 'live') });
    const fromId = subject.kind === 'artifact' ? subject.folderId : (all.find((f) => f.id === what.id)?.parentId ?? null);
    const nameOf = (id: string | null): string | null => (id === null ? null : (all.find((f) => f.id === id)?.name ?? null));
    const facts = { gains: reach(gains), loses: reach(loses), from: nameOf(fromId), to: nameOf(to), sites };
    const digest = createHash('sha256').update(JSON.stringify([facts, gains, loses])).digest('hex').slice(0, 32);
    return { ...facts, digest };
  }

  /**
   * After the person's confirmed move: what left a shared folder is taken off its site now; what joined one goes up
   * now when `publish` says so (else it waits, not sent). Then the person's change goes where automatic updates are on.
   */
  moved(what: { kind: 'artifact' | 'folder'; id: string }, before: { gains: FolderShareSite[]; loses: FolderShareSite[] }, publish: boolean, places: Array<string | null>): void {
    for (const lost of before.loses) {
      if (this.o.folders.get(lost.id)?.shares?.[lost.site]) this.push(lost.id, lost.site, new Set(), `without what moved out (${what.id})`);
    }
    if (publish) {
      const ids = what.kind === 'artifact' ? [what.id] : this.contentOf(this.require(what.id)).artifacts.map((a) => a.id);
      for (const gained of before.gains) {
        if (this.o.folders.get(gained.id)?.shares?.[gained.site]) this.push(gained.id, gained.site, new Set(ids), `with what moved in (${what.id}), as the person asked`);
      }
    }
    const sent = new Set([...before.loses, ...(publish ? before.gains : [])].map((over) => `${over.id} ${over.site}`));
    this.personChanged(places, { agent: false }, sent);
  }

  /** The shares a move of `what` to `to` would join and leave (for {@link moved}, read before the move). */
  moveShares(what: { kind: 'artifact' | 'folder'; id: string }, to: string | null): { gains: FolderShareSite[]; loses: FolderShareSite[] } {
    const all = this.o.folders.list();
    const subject = what.kind === 'artifact' ? { kind: 'artifact' as const, id: what.id, folderId: this.o.folders.liveId(this.o.store.get(what.id)?.folderId) } : { kind: 'folder' as const, id: what.id };
    return folderMoveShares(all, subject, to);
  }

  // ---- sharing -----------------------------------------------------------------------------------------------------

  /**
   * The site a share route names (unset: the default site) and the way the folder is shared there: the one asked for,
   * else the way it is shared there now, else the first the site takes folders as (`live` first). `check`: the site
   * must take folders that way (read again once when it seems not to), and a live site needs this computer signed in.
   */
  private async target(raw: unknown, rawSync: unknown, check = true, kept?: FolderShare): Promise<Target> {
    if (rawSync !== undefined && rawSync !== null && rawSync !== '' && rawSync !== 'snapshot' && rawSync !== 'live') throw new OpenArtifactsError('invalid_argument', 'sync: snapshot or live.');
    const asked = rawSync === 'snapshot' || rawSync === 'live' ? rawSync : null;
    const id = raw === undefined || raw === null || raw === '' ? this.o.sites.defaultId() : raw;
    if (!id) throw new OpenArtifactsError('invalid_argument', 'No site to share to: name one.', { fix: 'open-artifacts site list shows the sites; pass --site <name>.' });
    const entry = this.o.sites.require(id);
    const known = kept?.sync ?? (kept ? 'snapshot' : null);
    if (!check) return { entry, sync: asked ?? known ?? 'snapshot' };
    const pick = (): SyncMode | null => {
      const caps = this.o.sites.caps(entry);
      const live = !!this.o.link && !!caps.live?.folders;
      const snapshot = !!entry.url && !!caps.snapshot?.folders;
      if (asked) return (asked === 'live' ? live : snapshot) ? asked : null;
      if (known) return known;
      // `live` first, as the site lists them; live only once this computer is signed in there, when it takes snapshots too.
      if (live && (entry.remote || !snapshot)) return 'live';
      if (snapshot) return 'snapshot';
      return null;
    };
    let sync = pick();
    if (!sync) {
      // Read the site again once: it may take them since.
      await this.o.sites.refresh(entry).catch(() => undefined);
      sync = pick();
    }
    if (!sync) {
      throw new OpenArtifactsError(FOLDER_ERRORS.unsupported, `${entry.id} does not take shared folders${asked ? ` as ${asked === 'live' ? 'live artifacts' : 'snapshots'}` : ''}.`, {
        status: 400,
        fix: 'Share its artifacts one by one, or choose a site that takes folders.',
      });
    }
    if (sync === 'live' && (!entry.remote || !this.o.link?.remotes.get(entry.remote)?.refreshToken)) {
      throw new OpenArtifactsError('unauthorized', `This computer is not signed in to ${entry.id} for live artifacts.`, { status: 401, fix: `open-artifacts site login ${entry.id}` });
    }
    return { entry, sync };
  }

  /** The Link client of a live site. */
  private liveClient(entry: SiteEntry): ReturnType<NonNullable<FolderSharesOptions['link']>['foldersClient']> {
    if (!this.o.link || !entry.remote) throw new OpenArtifactsError('unauthorized', `This computer is not signed in to ${entry.id} for live artifacts.`, { status: 401, fix: `open-artifacts site login ${entry.id}` });
    return this.o.link.foldersClient(entry.remote);
  }

  /** A live site's refusal, with what to do when this computer's connection lacks the `share` scope. */
  private liveRefusal(entry: SiteEntry, error: unknown): OpenArtifactsError {
    const e = asError(error);
    if (e.code !== 'scope_missing') return e;
    if (entry.remote) this.o.link?.forgetHello(entry.remote);
    return new OpenArtifactsError('scope_missing', `This computer was connected to ${entry.id} before it could share folders there: connect it again to allow that.`, {
      status: 403,
      fix: `open-artifacts site login ${entry.id} (the person approves again).`,
    });
  }

  private requireEnabled(entry: SiteEntry): void {
    if (!this.o.sites.sharing().enabled) {
      throw new OpenArtifactsError(WEB_SHARE_DISABLED, 'Sharing to the web is turned off on this computer (sharing.enabled is false).', {
        status: 403,
        fix: 'The person turns it on in the settings (Sharing), or runs open-artifacts config set sharing.enabled true.',
      });
    }
    const off = this.o.sites.disabled(entry);
    if (off) throw off;
  }

  /** What a send of the folder to a site would do with each artifact of its tree (and each subfolder left out). */
  private plan(record: FolderRecord, entry: SiteEntry, sync: SyncMode, kept: FolderShare | undefined): Plan {
    const all = this.o.folders.list();
    const artifacts = this.nodes();
    const content = folderShareContent(all, artifacts, record.id, kept ? entry.id : undefined);
    const reused: string[] = [];
    const sends: ArtifactRecord[] = [];
    const skipped: Skipped[] = [];
    for (const item of kept?.excluded ?? []) {
      const kind = folderSubtreeHas(all, artifacts, record.id, item);
      if (kind === 'folder') skipped.push({ item, kind, code: 'excluded', message: 'Left out of this share: it stays in the folder here.' });
      else if (kind === 'artifact') skipped.push({ item, kind, code: 'excluded', message: 'Left out of this share: it stays in the folder here.' });
    }
    for (const { id } of content.artifacts) {
      const artifact = this.o.store.get(id);
      if (!artifact) continue;
      if (sync === 'live') {
        if (artifact.remote) {
          if (artifact.remote.name === entry.remote) reused.push(id);
          else skipped.push({ item: id, kind: 'artifact', code: 'conflict', message: `It is live on ${this.o.sites.siteIdOfRemote(artifact.remote.name)}: an artifact is live on one site.` });
          continue;
        }
      } else if (artifact.share) {
        const at = this.o.sites.siteIdOfEndpoint(artifact.share.endpoint);
        if (at === entry.id) reused.push(id);
        else skipped.push({ item: id, kind: 'artifact', code: 'conflict', message: `Its snapshot is on ${at}: an artifact has one snapshot on the web.` });
        continue;
      }
      sends.push(artifact);
    }
    return { content, reused, sends, skipped };
  }

  /** Room left at a share service: shares (`shares`) or shared folders (`folders`); `null` when it cannot be read. */
  private async left(endpoint: string, what: 'shares' | 'folders'): Promise<number | null> {
    try {
      const account = await this.o.webShare.account(endpoint, true);
      const limits = account.limits as { shares?: number; folders?: number } | undefined;
      const usage = account.usage as { shares?: number; folders?: number } | undefined;
      const limit = limits?.[what];
      if (typeof limit !== 'number' || !usage) return null;
      return Math.max(0, limit - (usage[what] ?? 0));
    } catch {
      return null;
    }
  }

  /** A refusal for what the service would refuse whole: too many artifacts or subfolders, or levels. */
  private tooLarge(content: FolderShareContent, sync: SyncMode): OpenArtifactsError | null {
    if (sync !== 'snapshot') return null;
    if (content.artifacts.length > WEB_FOLDER_LIMITS.items) {
      return new OpenArtifactsError('too_large', `A shared folder holds at most ${WEB_FOLDER_LIMITS.items} artifacts; this one has ${content.artifacts.length}.`, { status: 413, current: { limit: 'folder_items', value: content.artifacts.length } });
    }
    if (content.folders.length > WEB_FOLDER_LIMITS.subfolders) {
      return new OpenArtifactsError('too_large', `A shared folder holds at most ${WEB_FOLDER_LIMITS.subfolders} subfolders; this one has ${content.folders.length}.`, { status: 413, current: { limit: 'folder_folders', value: content.folders.length } });
    }
    return null;
  }

  /** `GET folders.share.facts?id=&site=[&sync=]`. */
  async shareFacts(rawId: unknown, rawSite: unknown, rawSync?: unknown): Promise<FolderShareFacts> {
    const record = this.require(rawId);
    const entry = (await this.target(rawSite, undefined, false)).entry;
    const kept = record.shares?.[entry.id];
    let refusal: OpenArtifactsError | null = null;
    let sync: SyncMode = rawSync === 'live' ? 'live' : 'snapshot';
    try {
      sync = (await this.target(entry.id, rawSync, true, kept)).sync;
      this.requireEnabled(entry);
    } catch (error) {
      refusal = asError(error);
    }
    const plan = this.plan(record, entry, sync, kept);
    refusal ??= this.tooLarge(plan.content, sync);
    const base = { id: record.id, site: entry.id, folders: plan.content.folders.length, reused: plan.reused };
    if (sync === 'live') {
      const caps = this.o.sites.caps(entry);
      return {
        ...base,
        endpoint: entry.liveUrl ?? entry.url ?? '',
        signedIn: !!entry.remote && !!this.o.link?.remotes.get(entry.remote)?.refreshToken,
        sync: 'live',
        uploads: [],
        publishes: plan.sends.map((a) => a.id),
        skipped: plan.skipped,
        guests: !caps.live?.folders?.sign_in && caps.live?.guests !== false,
        can_share: !refusal,
        ...(refusal ? { refusal: { code: refusal.code, message: refusal.message } } : {}),
      };
    }
    const endpoint = entry.url ?? '';
    const signedIn = !!endpoint && !!this.o.webShare.signedInUser(endpoint);
    const uploads: FolderShareFacts['uploads'] = [];
    const skipped = [...plan.skipped];
    let terms = { terms_url: '', privacy_url: '' };
    if (!refusal) {
      for (const artifact of plan.sends) {
        try {
          const facts = await this.o.webShare.facts(artifact.id, endpoint);
          terms = { terms_url: facts.terms_url, privacy_url: facts.privacy_url };
          if (facts.can_share) uploads.push({ artifact: artifact.id, files: facts.files, bytes: facts.bytes });
          else skipped.push({ item: artifact.id, kind: 'artifact', code: (facts.refusal?.code ?? 'error') as FolderLeftOutCode, message: facts.refusal?.message ?? 'It cannot be shared.' });
        } catch (error) {
          skipped.push({ item: artifact.id, kind: 'artifact', code: ((error as OpenArtifactsError).code ?? 'error') as FolderLeftOutCode, message: message(error) });
        }
      }
      if (!terms.terms_url) {
        const meta = await this.o.webShare.serviceMeta(endpoint).catch(() => null);
        if (meta) terms = { terms_url: meta.terms_url, privacy_url: meta.privacy_url };
      }
    }
    const left = signedIn && !refusal ? await this.left(endpoint, 'shares') : null;
    if (!refusal && left !== null && uploads.length > left) {
      refusal = new OpenArtifactsError('quota_exceeded', `Sharing it would upload ${uploads.length} artifact(s); the account has room for ${left} more share(s).`, {
        status: 403,
        current: { limit: 'shares', value: uploads.length },
      });
    }
    if (!refusal && signedIn && !kept && (await this.left(endpoint, 'folders')) === 0) {
      refusal = new OpenArtifactsError('quota_exceeded', 'The account has as many shared folders as it may: stop sharing one first.', { status: 403, current: { limit: 'folders', value: 1 } });
    }
    return {
      ...base,
      endpoint,
      signedIn,
      sync: 'snapshot',
      uploads,
      skipped,
      places: { needed: uploads.length, left },
      can_share: !refusal,
      ...(refusal ? { refusal: { code: refusal.code, message: refusal.message, ...(isRecord(refusal.current) ? (refusal.current as WebShareErrorDetail) : {}) } } : {}),
      ...terms,
    };
  }

  private setProgress(id: string, site: string, progress: FolderShareProgress): void {
    const all = this.progress.get(id) ?? {};
    const kept: FolderShareProgress = { ...progress, failures: [...(progress.failures ?? [])], at: now() };
    all[site] = kept;
    this.progress.set(id, all);
    this.o.emit?.({ type: 'folders/progress', id, site, progress: kept });
  }

  /** One artifact that did not go, as the progress lists it. */
  private failureOf(artifact: string, error: OpenArtifactsError): FolderShareFailure {
    const title = this.o.store.get(artifact)?.title;
    return { artifact, ...(title ? { title } : {}), code: error.code as FolderLeftOutCode, message: error.message };
  }

  /** `folders.share.status` and the answer of the share routes (without what live sites say: {@link liveView}). */
  shareView(id: string): FolderShareStatus {
    return { folder: this.o.folders.view(this.require(id)), progress: { ...(this.progress.get(id) ?? {}) } };
  }

  /**
   * {@link shareView} with, for each live site it is shared on, where its access is changed and (`here`) that access
   * as the site says it, without waiting long for a slow site.
   */
  async liveView(id: string): Promise<FolderShareStatus> {
    const view = this.shareView(id);
    const link = this.o.link;
    if (!link) return view;
    const live: NonNullable<FolderShareStatus['live']> = {};
    const wait = this.o.liveWaitMs ?? 1_500;
    for (const [site, share] of Object.entries(view.folder.shares ?? {})) {
      if (share.sync !== 'live') continue;
      const entry = this.o.sites.get(site);
      const remote = entry?.remote;
      if (!entry || !remote) {
        live[site] = { manage: 'reconnect' };
        continue;
      }
      if (!link.folderAccess(remote) && link.remotes.get(remote)?.refreshToken) {
        await within(
          Promise.resolve()
            .then(() => link.hello(remote, 5 * 60_000, Math.max(wait, 5_000)))
            .catch(() => null),
          wait,
        );
      }
      const access = link.folderAccess(remote);
      if (!access) continue;
      const manage = !access.offered ? 'site' : access.scoped && link.remotes.get(remote)?.refreshToken ? 'here' : 'reconnect';
      let sharing: FolderShareView | undefined;
      if (manage === 'here') {
        const reading = Promise.resolve()
          .then(() => link.foldersClient(remote).folderShareView(share.id, { timeoutMs: 10_000 }))
          .catch((error) => {
            if ((error as OpenArtifactsError).code === 'scope_missing') link.forgetHello(remote);
            this.o.log(`folders: could not read the sharing of ${id} on ${site}: ${message(error)}`);
            return undefined;
          });
        sharing = await within(reading, wait);
      }
      live[site] = { manage, ...(sharing ? { sharing } : {}) };
    }
    if (Object.keys(live).length) view.live = live;
    return view;
  }

  /** `GET folders.share.status?id=[&fresh=1]`: `fresh` reads each of its shares from its site again. */
  async shareStatus(rawId: unknown, fresh: boolean): Promise<FolderShareStatus> {
    const record = this.require(rawId);
    if (fresh) {
      for (const [site, share] of Object.entries(record.shares ?? {})) {
        if (share.sync === 'live') {
          const entry = this.o.sites.get(site);
          try {
            if (!entry) throw new OpenArtifactsError('not_found', `${site} is not on the list.`);
            await this.liveClient(entry).folderShareView(share.id, { timeoutMs: 10_000 });
          } catch (error) {
            if ((error as OpenArtifactsError).code === 'not_found' && entry) this.ended(record.id, site, share, 'gone');
            else this.o.log(`folders: could not read ${record.id} on ${site}: ${message(error)}`);
          }
          continue;
        }
        let remote: WebFolder | null = null;
        try {
          remote = (await this.o.webShare.folderClient(share.endpoint).getFolder(share.id)).folder;
        } catch (error) {
          if ((error as OpenArtifactsError).code !== 'not_found') {
            this.o.log(`folders: could not read ${record.id} on ${site}: ${message(error)}`);
            continue;
          }
        }
        if (remote && remote.status === 'live') {
          const at = remote.updated_at;
          this.o.folders.patch(record.id, (r) => {
            const kept = r.shares?.[site];
            if (kept?.id !== share.id || kept.updated_at === at) return false;
            kept.updated_at = at;
          });
          continue;
        }
        this.ended(record.id, site, share, remote?.status === 'removed' ? 'removed' : remote?.status === 'revoked' ? 'revoked' : 'gone', remote?.removed_reason);
      }
    }
    return this.liveView(record.id);
  }

  /** A folder's share on a site ended without this computer stopping it: kept as `ended` until it is shared there again. */
  private ended(id: string, site: string, share: FolderShare, status: FolderShareEnded['status'], reason?: string): void {
    this.o.folders.patch(id, (r) => {
      if (r.shares?.[site]?.id !== share.id) return false;
      delete r.shares[site];
      r.ended = { ...(r.ended ?? {}), [site]: { status, url: share.url, ...(reason ? { reason } : {}), at: now() } };
    });
    this.o.log(`folders: ${id} is no longer shared on ${site} (${status})`);
    this.o.changed(Object.keys(share.members));
  }

  /** The service ended these shares (artifacts with no page of their own in no live shared folder any more): forgotten here. */
  private forgetRevoked(endpoint: string, revoked: string[], before: Record<string, string> = {}): string[] {
    const forgotten: string[] = [];
    if (!revoked.length) return forgotten;
    const wanted = new Set(revoked);
    for (const record of this.o.store.list()) {
      if (record.share && record.share.endpoint === endpoint && wanted.has(record.share.id)) {
        if (this.o.webShare.dropShare(record.id, record.share.id)) forgotten.push(record.id);
      }
    }
    // Those in the trash: their records are not in the list. The members the share had before, and every folder's.
    const candidates: Array<[string, string]> = Object.entries(before);
    for (const f of this.o.folders.list()) for (const share of Object.values(f.shares ?? {})) if (share.endpoint === endpoint) candidates.push(...Object.entries(share.members));
    for (const [artifact, shareId] of candidates) {
      if (!wanted.has(shareId) || forgotten.includes(artifact)) continue;
      const trashed = this.o.store.trashed(artifact);
      if (trashed?.share?.id === shareId) {
        this.o.store.updateTrashed(artifact, { share: null });
        forgotten.push(artifact);
        this.o.log(`share: ${artifact} (in the trash) is no longer shared at ${endpoint}: it left its last shared folder there`);
      }
    }
    return forgotten;
  }

  /**
   * What a send gives the site now: the artifacts of the tree that are there (each one's key there), but those not
   * allowed (`allowed`), and what that send records ({@link FolderSent}).
   */
  private listing(record: FolderRecord, entry: SiteEntry, sync: SyncMode, content: FolderShareContent, allowed: (id: string) => boolean): { members: Record<string, string>; sent: ReturnType<typeof folderSentOf>['sent'] } {
    const members: Record<string, string> = {};
    const keys = new Set<string>();
    for (const { id } of content.artifacts) {
      if (!allowed(id)) continue;
      const artifact = this.o.store.get(id);
      if (!artifact) continue;
      let key: string | null = null;
      if (sync === 'live') key = artifact.remote && artifact.remote.name === entry.remote ? artifact.id : null;
      else key = artifact.share && this.o.sites.siteIdOfEndpoint(artifact.share.endpoint) === entry.id ? artifact.share.id : null;
      if (!key || keys.has(key)) continue;
      keys.add(key);
      members[id] = key;
    }
    return { members, sent: folderSentOf(record, content, members).sent };
  }

  /**
   * The id a folder has on a live site: that of a folder here shared there live (itself, or inside one that is); any
   * other id is taken as the site's own. A folder of this library that is not on the site is refused, saying so.
   */
  siteFolderId(id: string, siteId: string): string {
    for (const record of this.o.folders.list()) {
      const share = record.shares?.[siteId];
      if (share?.sync !== 'live') continue;
      if (record.id === id) return share.id;
      if (share.folders?.[id]) return share.folders[id];
    }
    if (!this.o.folders.get(id)) return id;
    throw new OpenArtifactsError('not_found', `The folder ${id} is of this computer's library and is not on ${siteId} live.`, {
      fix: `Name the folder's id on the site (the end of its address, /f/<id>). A handoff of a folder here is its checkpoint: open-artifacts folder checkpoint ${id}.`,
    });
  }

  /**
   * `POST folders.share`: uploads (or publishes) what is not on the site yet, one after another, sends new revisions of
   * those there that changed (`update`), then the tree. An artifact that could not go is left out and said in the
   * progress (`failed`); the tree goes all the same. `how.extra`: a send nobody asked for just now, which puts up only
   * these artifacts besides what the last send had.
   */
  async share(body: Record<string, unknown>, how: { automatic?: boolean; extra?: Set<string> } = {}): Promise<FolderShareStatus> {
    const record = this.require(body.id);
    const siteId = body.site === undefined || body.site === null || body.site === '' ? this.o.sites.defaultId() : body.site;
    const kept = typeof siteId === 'string' ? record.shares?.[this.o.sites.get(siteId)?.id ?? siteId] : undefined;
    const { entry, sync } = await this.target(body.site, body.sync, true, kept);
    if (kept && (kept.sync ?? 'snapshot') !== sync) {
      throw new OpenArtifactsError('conflict', `The folder ${record.id} is shared on ${entry.id} as ${kept.sync === 'live' ? 'live artifacts' : 'snapshots'} already.`, {
        status: 409,
        fix: `Stop it there first (open-artifacts folder share ${record.id} --stop --site ${entry.id}).`,
      });
    }
    this.requireEnabled(entry);
    const bool = (value: unknown, field: string): boolean | undefined => {
      if (value === undefined || value === null) return undefined;
      if (typeof value !== 'boolean') throw new OpenArtifactsError('invalid_argument', `${field}: true or false.`);
      return value;
    };
    const options: SendOptions = {
      allowCopy: bool(body.allow_copy, 'allow_copy') ?? kept?.allow_copy ?? true,
      auto: bool(body.auto, 'auto') ?? kept?.auto ?? false,
      update: bool(body.update, 'update') ?? false,
      automatic: how.automatic === true,
      extra: how.extra ?? null,
    };
    // A send nobody asked for goes only where the folder is still shared.
    if (options.extra && !kept) return this.liveView(record.id);
    if (kept && sync === 'snapshot') {
      // What it left out when the service took it down may be live again: a tree without it would end it there.
      const back = await this.recheck(record.id, entry.id);
      if (options.extra && back.length) options.extra = new Set([...options.extra, ...back]);
    }
    const key = `${record.id} ${entry.id}`;
    const previous = this.running.get(key);
    if (previous) {
      if (!options.extra) throw new OpenArtifactsError('conflict', `The folder ${record.id} is being sent to ${entry.id} already.`, { status: 409 });
      await previous.catch(() => undefined);
      if (this.closed) return this.liveView(record.id);
      // An artifact can move, go to the trash, or come back while the site is receiving the previous tree.
      return this.share({ ...body, site: entry.id }, how);
    }
    const work = this.sendPlanned(record, entry, sync, kept, body, options);
    this.running.set(key, work);
    try {
      await work;
    } finally {
      this.running.delete(key);
    }
    return this.liveView(record.id);
  }

  private async sendPlanned(record: FolderRecord, entry: SiteEntry, sync: SyncMode, kept: FolderShare | undefined, body: Record<string, unknown>, options: SendOptions): Promise<void> {
    let plan = this.plan(record, entry, sync, kept);
    const large = this.tooLarge(plan.content, sync);
    if (large) throw large;
    if (options.extra) plan = { ...plan, sends: plan.sends.filter((a) => options.extra!.has(a.id)) };
    if (sync === 'live') {
      const access = body.access === undefined || body.access === null ? undefined : body.access;
      if (access !== undefined && !ACCESS.includes(access as FolderGeneralAccess)) throw new OpenArtifactsError('invalid_argument', 'access: restricted or link.');
      const role = body.role === undefined || body.role === null ? undefined : body.role;
      if (role !== undefined && !ROLES.includes(role as ShareRole)) throw new OpenArtifactsError('invalid_argument', 'role: viewer, commenter or editor.');
      if (role !== undefined && access !== undefined && access !== 'link') throw new OpenArtifactsError('invalid_argument', 'role is the role a link gives: with access link.');
      if (access !== undefined) options.access = access as FolderGeneralAccess;
      if (role !== undefined) options.role = role as ShareRole;
    } else {
      if (body.access !== undefined || body.role !== undefined) {
        throw new OpenArtifactsError('invalid_argument', 'A folder of snapshots is shared by its link: access and role are for a live site.');
      }
      if (plan.sends.length) {
        const left = await this.left(entry.url!, 'shares');
        if (left !== null && plan.sends.length > left) {
          throw new OpenArtifactsError('quota_exceeded', `Sharing it would upload ${plan.sends.length} artifact(s); the account at ${entry.id} has room for ${left} more share(s).`, {
            status: 403,
            current: { limit: 'shares', value: plan.sends.length },
          });
        }
      }
      if (!kept && (await this.left(entry.url!, 'folders')) === 0) {
        throw new OpenArtifactsError('quota_exceeded', `The account at ${entry.id} has as many shared folders as it may: stop sharing one first.`, { status: 403, current: { limit: 'folders', value: 1 } });
      }
    }
    if (sync === 'live') await this.sendLive(record.id, entry, plan, options);
    else await this.send(record.id, entry, this.o.webShare.folderClient(entry.url!), plan, options);
  }

  /** Who may be on the tree a send gives: every artifact (the person's send), or what was there and what it may put up. */
  private allowed(kept: FolderShare | undefined, options: SendOptions): (id: string) => boolean {
    if (!options.extra) return () => true;
    const had = kept?.members ?? {};
    return (id) => Object.hasOwn(had, id) || options.extra!.has(id);
  }

  /** The share as a send records it: what it had, its settings, and what the record kept that a send does not change. */
  private kept(kept: FolderShare | undefined, next: Omit<FolderShare, 'excluded'>): FolderShare {
    return { ...next, ...(kept?.excluded?.length ? { excluded: kept.excluded } : {}) };
  }

  /**
   * A folder to a live site: publishes its artifacts not live there yet (one after another; one that cannot go is left
   * out and said in the progress), then puts the folder whole, then, the first time, its general access when asked.
   */
  private async sendLive(id: string, entry: SiteEntry, plan: Plan, options: SendOptions): Promise<void> {
    const link = this.o.link!;
    const remote = entry.remote!;
    const progress: FolderShareProgress = { phase: 'uploading', artifacts_done: 0, artifacts_total: plan.sends.length, current: null, error: null, code: null, failures: [], at: now() };
    this.setProgress(id, entry.id, progress);
    let failure: OpenArtifactsError | null = null;
    const touched = new Set<string>();
    for (const artifact of plan.sends) {
      progress.current = artifact.id;
      this.setProgress(id, entry.id, progress);
      try {
        const current = this.o.store.get(artifact.id);
        if (current && !current.remote) {
          await link.publish(current, remote);
          touched.add(artifact.id);
          if (options.automatic) this.o.log(`audit: published ${artifact.id} to ${entry.id} as part of the folder ${id} by itself`);
        }
      } catch (error) {
        const failed = asError(error);
        failure ??= failed;
        progress.failures.push(this.failureOf(artifact.id, failed));
        this.o.log(`folders: ${artifact.id} was left out of ${id} on ${entry.id}: ${failed.code}: ${failed.message}`);
      }
      progress.artifacts_done++;
    }
    progress.phase = 'listing';
    progress.current = null;
    this.setProgress(id, entry.id, progress);
    try {
      const record = this.require(id);
      const kept = record.shares?.[entry.id];
      const content = this.contentOf(record, kept ? entry.id : undefined);
      const list = this.listing(record, entry, 'live', content, this.allowed(kept, options));
      // Filed there by an earlier send and in the folder no longer (moved out, left out, in the trash): the site moves
      // each to the top level of the person's library there. Once put, they are no longer members.
      const listed = new Set(Object.values(list.members));
      const remove = [...new Set(Object.entries(kept?.members ?? {}).filter(([artifact, site]) => !Object.hasOwn(list.members, artifact) && !listed.has(site)).map(([, site]) => site))];
      const put: LinkFolderPut = {
        key: record.id,
        name: record.name,
        ...(record.description ? { description: record.description } : {}),
        home: list.sent.home,
        folders: content.folders.map((f) => ({ key: f.id, name: f.name, parent: f.parentId })),
        items: content.artifacts.filter((a) => Object.hasOwn(list.members, a.id)).map((a) => ({ artifact: list.members[a.id]!, folder: a.folderId })),
        ...(!kept && options.access ? { access: { general: options.access, role: options.role ?? 'viewer' } } : {}),
        ...(remove.length ? { remove } : {}),
      };
      const done = await this.liveClient(entry).putFolder(put);
      const share = this.kept(kept, {
        id: done.folder.id,
        url: done.folder.url,
        endpoint: entry.liveUrl ?? entry.url ?? '',
        sync: 'live',
        auto: options.auto,
        allow_copy: options.allowCopy,
        updated_at: now(),
        members: list.members,
        folders: done.folders,
        sent: list.sent,
      });
      const before = kept?.members ?? {};
      this.o.folders.patch(id, (r) => {
        r.shares = { ...(r.shares ?? {}), [entry.id]: share };
        if (r.ended) delete r.ended[entry.id];
      });
      for (const artifact of [...Object.keys(before), ...Object.keys(list.members)]) touched.add(artifact);
      this.o.log(`folders: sent ${id} to ${entry.id} (${put.items.length} live artifact(s), ${put.folders.length} subfolder(s)${remove.length ? `, ${remove.length} taken out` : ''})`);
    } catch (error) {
      const failed = this.liveRefusal(entry, error);
      this.setProgress(id, entry.id, { ...progress, phase: 'failed', error: failed.message, code: failed.code });
      if (touched.size) this.o.changed([...touched]);
      throw failed;
    }
    this.setProgress(id, entry.id, failure ? { ...progress, phase: 'failed', error: failure.message, code: failure.code } : { ...progress, phase: 'done' });
    if (touched.size) this.o.changed([...touched]);
  }

  /** A folder to a share service: uploads, new revisions (`update`), then the tree. */
  private async send(id: string, entry: SiteEntry, client: WebShareClient, plan: Plan, options: SendOptions): Promise<void> {
    const endpoint = entry.url!;
    const progress: FolderShareProgress = { phase: 'uploading', artifacts_done: 0, artifacts_total: plan.sends.length, current: null, error: null, code: null, failures: [], at: now() };
    this.setProgress(id, entry.id, progress);
    let failure: OpenArtifactsError | null = null;
    const touched = new Set<string>();
    for (const artifact of plan.sends) {
      progress.current = artifact.id;
      this.setProgress(id, entry.id, progress);
      try {
        // Shared since the plan was made (by hand, meanwhile): used as it is.
        if (!this.o.store.get(artifact.id)?.share) {
          await this.o.webShare.share(artifact.id, { endpoint, allow_copy: options.allowCopy, visibility: 'folder' });
          if (options.auto) await this.o.webShare.settings(artifact.id, { auto: true });
          touched.add(artifact.id);
          if (options.automatic) this.o.log(`audit: shared ${artifact.id} on ${entry.id} as part of the folder ${id} by itself`);
        }
      } catch (error) {
        const failed = asError(error);
        failure ??= failed;
        progress.failures.push(this.failureOf(artifact.id, failed));
        this.o.log(`folders: ${artifact.id} was left out of ${id} on ${entry.id}: ${failed.code}: ${failed.message}`);
      }
      progress.artifacts_done++;
    }
    if (options.update) {
      for (const artifactId of plan.reused) {
        try {
          if (this.o.webShare.status(artifactId).behind) {
            progress.current = artifactId;
            this.setProgress(id, entry.id, progress);
            await this.o.webShare.update(artifactId);
            touched.add(artifactId);
          }
        } catch (error) {
          const failed = asError(error);
          failure ??= failed;
          progress.failures.push(this.failureOf(artifactId, failed));
          this.o.log(`folders: the new revision of ${artifactId} did not go to ${entry.id}: ${failed.code}: ${failed.message}`);
        }
      }
    }
    progress.phase = 'listing';
    progress.current = null;
    this.setProgress(id, entry.id, progress);
    try {
      const record = this.require(id);
      const kept = record.shares?.[entry.id];
      const content = this.contentOf(record, kept ? entry.id : undefined);
      const list = this.listing(record, entry, 'snapshot', content, this.allowed(kept, options));
      const tree: Required<Pick<WebFolderCreate, 'folders' | 'items'>> = {
        folders: content.folders.map((f) => ({ key: f.id, name: f.name, ...(f.parentId ? { parent: f.parentId } : {}) })),
        items: content.artifacts.filter((a) => Object.hasOwn(list.members, a.id)).map((a) => ({ share: list.members[a.id]!, ...(a.folderId ? { folder: a.folderId } : {}) })),
      };
      let remote: WebFolder;
      let revoked: string[] = [];
      const create = async (): Promise<WebFolder> =>
        (
          await client.createFolder({
            title: record.name,
            ...(record.description ? { description: record.description } : {}),
            ...(list.sent.home ? { home: list.sent.home } : {}),
            ...tree,
          })
        ).folder;
      if (!kept) remote = await create();
      else {
        try {
          await client.patchFolder(kept.id, { title: record.name, description: record.description || null });
          const changed = await client.putFolderItems(kept.id, { ...tree, home: list.sent.home });
          revoked = changed.revoked;
          remote = changed.folder;
        } catch (error) {
          const code = (error as OpenArtifactsError).code;
          if (code !== 'not_found' && code !== 'conflict') throw error;
          // Gone at the site (stopped elsewhere, taken down): made anew.
          const old = await client.getFolder(kept.id).then((got) => got.folder, () => null);
          if (old && old.status === 'live') throw error;
          this.o.log(`folders: ${id} was no longer shared on ${entry.id} (${old?.status ?? 'gone'}); sharing it anew`);
          remote = await create();
        }
      }
      const share = this.kept(kept, {
        id: remote.id,
        url: remote.url,
        endpoint,
        auto: options.auto,
        allow_copy: options.allowCopy,
        updated_at: remote.updated_at,
        members: list.members,
        sent: list.sent,
      });
      const before = kept?.members ?? {};
      this.o.folders.patch(id, (r) => {
        r.shares = { ...(r.shares ?? {}), [entry.id]: share };
        if (r.ended) delete r.ended[entry.id];
      });
      const forgotten = this.forgetRevoked(endpoint, revoked, before);
      for (const artifact of [...Object.keys(before), ...Object.keys(list.members), ...forgotten]) touched.add(artifact);
      this.o.log(`folders: sent ${id} to ${entry.id} (${tree.items.length} artifact(s), ${tree.folders.length} subfolder(s)${revoked.length ? `, ${revoked.length} share(s) ended by the service` : ''})`);
    } catch (error) {
      const failed = asError(error);
      this.setProgress(id, entry.id, { ...progress, phase: 'failed', error: failed.message, code: failed.code });
      if (touched.size) this.o.changed([...touched]);
      throw failed;
    }
    this.setProgress(id, entry.id, failure ? { ...progress, phase: 'failed', error: failure.message, code: failure.code } : { ...progress, phase: 'done' });
    if (touched.size) this.o.changed([...touched]);
  }

  /** `POST folders.share.settings { id, site, auto?, allow_copy?, sharing? }`. */
  async shareSettings(body: Record<string, unknown>): Promise<{ view: FolderShareStatus; said: string[]; site: string }> {
    const record = this.require(body.id);
    const entry = (await this.target(body.site, undefined, false)).entry;
    const share = record.shares?.[entry.id];
    if (!share) throw new OpenArtifactsError('not_found', `The folder ${record.id} is not shared on ${entry.id}.`, { status: 404 });
    this.requireEnabled(entry);
    const bool = (value: unknown, field: string): boolean | undefined => {
      if (value === undefined || value === null) return undefined;
      if (typeof value !== 'boolean') throw new OpenArtifactsError('invalid_argument', `${field}: true or false.`);
      return value;
    };
    const auto = bool(body.auto, 'auto');
    const allowCopy = bool(body.allow_copy, 'allow_copy');
    const said: string[] = [];
    if (share.sync === 'live') {
      if (allowCopy !== undefined) throw new OpenArtifactsError('unsupported', `A folder on ${entry.id} holds live artifacts: there is no copying to set.`, { status: 422 });
      if (body.sharing !== undefined) {
        if (!isRecord(body.sharing)) throw new OpenArtifactsError('invalid_argument', 'sharing: the change of its sharing on the site (access, members, links, reset, guests).');
        const { id: _id, ...change } = body.sharing as Record<string, unknown>;
        for (const field of Object.keys(change)) {
          if (!['access', 'members', 'links', 'reset', 'guests'].includes(field)) throw new OpenArtifactsError('invalid_argument', `sharing.${field}: a folder's sharing has access, members, links, reset and guests (removal only).`);
        }
        if (change.access !== undefined && !ACCESS.includes(change.access as FolderGeneralAccess)) throw new OpenArtifactsError('invalid_argument', 'sharing.access: restricted or link.');
        if (!Object.keys(change).length) throw new OpenArtifactsError('invalid_argument', 'sharing: nothing to change.');
        const remote = entry.remote;
        const access = remote && this.o.link ? (await this.o.link.hello(remote, 60_000, 5_000).catch(() => null), this.o.link.folderAccess(remote)) : null;
        if (!access?.offered) {
          throw new OpenArtifactsError('unsupported', `${entry.id} does not let this computer change who may open a folder: it is set on the site.`, { status: 422, fix: 'Open it on the site and change its sharing there.' });
        }
        if (!access.scoped || !this.o.link?.remotes.get(remote!)?.refreshToken) throw this.liveRefusal(entry, new OpenArtifactsError('scope_missing', 'scope missing'));
        try {
          await this.liveClient(entry).changeFolderShare({ ...(change as Omit<FolderShareRequest, 'id'>), id: share.id });
        } catch (error) {
          throw this.liveRefusal(entry, error);
        }
        said.push(`its sharing on ${entry.id}`);
      }
    } else {
      if (body.sharing !== undefined) throw new OpenArtifactsError('unsupported', `A folder of snapshots on ${entry.id} is shared by its link: only automatic updates and copying change.`, { status: 422 });
      const failed: string[] = [];
      if (auto !== undefined || allowCopy !== undefined) {
        for (const [artifact, shareId] of Object.entries(share.members)) {
          if (this.o.store.get(artifact)?.share?.id !== shareId) continue;
          try {
            await this.o.webShare.settings(artifact, { ...(auto !== undefined ? { auto } : {}), ...(allowCopy !== undefined ? { allow_copy: allowCopy } : {}) });
          } catch (error) {
            failed.push(artifact);
            this.o.log(`folders: the settings of ${artifact} did not change: ${message(error)}`);
          }
        }
      }
      if (allowCopy !== undefined) said.push(`copying ${allowCopy ? 'allowed' : 'not allowed'}`);
      if (failed.length) {
        this.saveSettings(record.id, entry.id, auto, allowCopy);
        this.o.changed(Object.keys(share.members));
        throw new OpenArtifactsError('error', `The settings changed for every artifact but ${failed.join(', ')}; try again.`, { status: 502 });
      }
    }
    this.saveSettings(record.id, entry.id, auto, allowCopy);
    if (auto !== undefined) said.unshift(`automatic updates ${auto ? 'on' : 'off'}`);
    this.o.changed(Object.keys(share.members));
    // Turned on while behind: what changed goes a while later.
    if (auto === true) this.personChanged([record.id], { agent: false });
    return { view: await this.liveView(record.id), said, site: entry.id };
  }

  private saveSettings(id: string, site: string, auto: boolean | undefined, allowCopy: boolean | undefined): void {
    if (auto === undefined && allowCopy === undefined) return;
    this.o.folders.patch(id, (r) => {
      const kept = r.shares?.[site];
      if (!kept) return false;
      if (auto !== undefined) kept.auto = auto;
      if (allowCopy !== undefined) kept.allow_copy = allowCopy;
    });
    if (auto === false) {
      const key = `${id} ${site}`;
      clearTimeout(this.timers.get(key)?.timer);
      this.timers.delete(key);
    }
  }

  /**
   * `POST folders.share.stop { id, site }`. A snapshot share: its link answers 404 from then on, and its artifacts with
   * no page of their own end. A live one: the folder there is its owner's alone again; it and its artifacts stay.
   */
  async shareStop(body: Record<string, unknown>): Promise<{ view: FolderShareStatus; site: string }> {
    const record = this.require(body.id);
    const sites = Object.keys(record.shares ?? {});
    const entry = (await this.target(body.site ?? (sites.length === 1 ? sites[0] : undefined), undefined, false)).entry;
    const share = record.shares?.[entry.id];
    if (!share) throw new OpenArtifactsError('not_found', `The folder ${record.id} is not shared on ${entry.id}.`, { status: 404 });
    const key = `${record.id} ${entry.id}`;
    clearTimeout(this.timers.get(key)?.timer);
    this.timers.delete(key);
    let revoked: string[] = [];
    if (share.sync === 'live') {
      try {
        await this.liveClient(entry).stopFolder(record.id);
      } catch (error) {
        if ((error as OpenArtifactsError).code !== 'not_found') throw this.liveRefusal(entry, error);
      }
    } else {
      try {
        revoked = (await this.o.webShare.folderClient(share.endpoint).deleteFolder(share.id)).revoked;
      } catch (error) {
        if ((error as OpenArtifactsError).code !== 'not_found') throw error;
      }
    }
    this.o.folders.patch(record.id, (r) => {
      if (!r.shares?.[entry.id]) return false;
      delete r.shares[entry.id];
    });
    const forgotten = this.forgetRevoked(share.endpoint, revoked, share.members);
    const progress = this.progress.get(record.id);
    if (progress) delete progress[entry.id];
    this.o.log(`folders: stopped sharing ${record.id} on ${entry.id} (${share.url})`);
    this.o.changed([...new Set([...Object.keys(share.members), ...forgotten])]);
    return { view: await this.liveView(record.id), site: entry.id };
  }

  /**
   * `POST folders.share.exclude { id, site, exclude?, include? }`: artifacts or subfolders of the tree left out of the
   * share, or taken back in. What it changes goes up with the next send (by itself with automatic updates).
   */
  async shareExclude(body: Record<string, unknown>): Promise<{ view: FolderShareStatus; site: string; said: string[] }> {
    const record = this.require(body.id);
    const entry = (await this.target(body.site, undefined, false)).entry;
    const share = record.shares?.[entry.id];
    if (!share) throw new OpenArtifactsError('not_found', `The folder ${record.id} is not shared on ${entry.id}.`, { status: 404 });
    const list = (raw: unknown, field: string): string[] => {
      if (raw === undefined || raw === null) return [];
      if (!Array.isArray(raw)) throw new OpenArtifactsError('invalid_argument', `${field}: a list of artifact or folder ids.`);
      return raw.map((one) => (typeof one === 'string' && one.startsWith('fld_') ? one : (artifactIdOf(one) ?? String(one))));
    };
    const exclude = list(body.exclude, 'exclude');
    const include = list(body.include, 'include');
    if (!exclude.length && !include.length) throw new OpenArtifactsError('invalid_argument', 'exclude or include: the artifacts or subfolders to leave out, or to take back in.');
    const all = this.o.folders.list();
    const artifacts = this.nodes();
    const had = share.excluded ?? [];
    for (const item of exclude) {
      if (!folderSubtreeHas(all, artifacts, record.id, item)) throw new OpenArtifactsError('not_found', `${item} is not in the folder's tree.`, { status: 404 });
    }
    for (const item of include) {
      if (!had.includes(item) && !folderSubtreeHas(all, artifacts, record.id, item)) throw new OpenArtifactsError('not_found', `${item} is neither in the folder's tree nor left out of it.`, { status: 404 });
    }
    this.o.folders.patch(record.id, (r) => {
      const kept = r.shares?.[entry.id];
      if (!kept) return false;
      const next = (kept.excluded ?? []).filter((item) => !include.includes(item));
      for (const item of exclude) if (!next.includes(item)) next.push(item);
      if (next.length) kept.excluded = next;
      else delete kept.excluded;
    });
    if (share.auto) this.later(record.id, entry.id);
    const said = [...(exclude.length ? [`left ${exclude.join(', ')} out`] : []), ...(include.length ? [`took ${include.join(', ')} back in`] : [])];
    return { view: await this.liveView(record.id), site: entry.id, said };
  }

  // ---- what happens to artifacts --------------------------------------------------------------------------------------

  /**
   * Takes an artifact off what the shares on `site` (or at `endpoint`) had, and leaves it out of them from then on.
   * Answers the shares it left it out of (those that took it until now).
   */
  private leaveOut(artifact: string, matches: (share: FolderShare, site: string) => boolean, key?: string): SharedFolderAt[] {
    const left: SharedFolderAt[] = [];
    for (const folder of this.o.folders.list()) {
      for (const [site, share] of Object.entries(folder.shares ?? {})) {
        if (!matches(share, site)) continue;
        const inside = this.contentOf(folder, site).artifacts.some((a) => a.id === artifact);
        const member = Object.hasOwn(share.members, artifact) && (key === undefined || share.members[artifact] === key);
        if (!inside && !member) continue;
        this.o.folders.patch(folder.id, (r) => {
          const kept = r.shares?.[site];
          if (!kept) return false;
          const gone = kept.members[artifact];
          if (member) delete kept.members[artifact];
          // The site shows the folder without it from now on.
          if (member && kept.sent && gone !== undefined) {
            kept.sent.items = kept.sent.items.filter(([one]) => one !== gone);
            if (kept.sent.home === gone) kept.sent.home = null;
          }
          if (inside && !(kept.excluded ?? []).includes(artifact)) {
            kept.excluded = [...(kept.excluded ?? []), artifact];
            left.push({ folder: folder.id, site });
          }
        });
      }
    }
    return left;
  }

  /**
   * An artifact's snapshot ended here (`WebShareHub` `shareEnded`): it is no longer part of the folders shared at that
   * service, and they leave it out from then on, so a later send does not upload it again. Answers the folders that
   * left it out.
   */
  shareEnded(artifact: string, share: ArtifactWebShare): SharedFolderAt[] {
    return this.leaveOut(artifact, (kept) => kept.endpoint === share.endpoint && kept.sync !== 'live', share.id);
  }

  /**
   * An artifact's snapshot taken down was taken back (`WebShareHub` `shareBack`: the service restored it live): the
   * folders that left it out then take it again, and each sends its tree with it (in the background), as for an
   * artifact back from the trash. A share stopped since, or made again, is not touched.
   */
  shareBack(artifact: string, share: ArtifactWebShare, folders: readonly SharedFolderAt[]): void {
    for (const { folder, site } of folders) {
      const kept = this.o.folders.get(folder)?.shares?.[site];
      if (!kept || kept.endpoint !== share.endpoint || kept.sync === 'live') continue;
      this.o.folders.patch(folder, (r) => {
        const one = r.shares?.[site];
        if (!one?.excluded?.includes(artifact)) return false;
        const next = one.excluded.filter((item) => item !== artifact);
        if (next.length) one.excluded = next;
        else delete one.excluded;
      });
      this.o.log(`folders: ${folder} on ${site} takes ${artifact} again: the share service restored it`);
      const record = this.o.folders.get(folder);
      const inside = !!record && this.contentOf(record, site).artifacts.some((a) => a.id === artifact);
      // A send asking about it now takes it as it is: nothing more to send.
      if (inside && !this.rechecking.has(`${folder} ${site}`)) this.push(folder, site, new Set([artifact]), `with ${artifact} (restored by the share service)`);
    }
  }

  /**
   * Before a send of a folder's snapshots: the artifacts it left out when the service took them down are asked about
   * again, and those restored live since are taken back (and so are in the tree again). Answers those.
   */
  private async recheck(folder: string, site: string): Promise<string[]> {
    const key = `${folder} ${site}`;
    this.rechecking.set(key, (this.rechecking.get(key) ?? 0) + 1);
    try {
      return await this.o.webShare.recheckLeftOut(folder, site);
    } catch (error) {
      this.o.log(`folders: could not ask about what ${folder} left out on ${site}: ${message(error)}`);
      return [];
    } finally {
      const left = (this.rechecking.get(key) ?? 1) - 1;
      if (left > 0) this.rechecking.set(key, left);
      else this.rechecking.delete(key);
    }
  }

  /** An artifact taken off a live site altogether (`shares.stop`): the folders shared there leave it out from then on. */
  excludeEverywhere(artifact: string, site: string): void {
    this.leaveOut(artifact, (kept, at) => at === site && kept.sync === 'live');
  }

  /** An artifact went to the trash: each share that had it sends its tree again without it (in the background). */
  trashed(artifact: string): void {
    for (const folder of this.o.folders.list()) {
      for (const [site, share] of Object.entries(folder.shares ?? {})) {
        if (Object.hasOwn(share.members, artifact)) this.push(folder.id, site, new Set(), `without ${artifact} (in the trash)`);
      }
    }
  }

  /** An artifact came back from the trash: each share that takes it puts it up again (in the background). */
  restored(record: ArtifactRecord): void {
    const all = this.o.folders.list();
    for (const over of artifactSharesOver(all, { id: record.id, folderId: record.folderId ?? null })) {
      if (all.find((f) => f.id === over.id)?.shares?.[over.site]) this.push(over.id, over.site, new Set([record.id]), `with ${record.id} (back from the trash)`);
    }
  }
}
