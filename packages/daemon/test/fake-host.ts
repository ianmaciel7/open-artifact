/**
 * A fake cloud host for the daemon's Link tests: the Link API (`/api/open-artifacts.link.*`) over `node:http`, kept in
 * memory. It does what the contract in the protocol's `link.ts` says and lets a test steer it: approve or refuse a
 * device sign-in, answer `slow_down`, let access tokens run out, revoke refresh tokens, edit files as a person, send
 * events, drop the event stream, refuse acknowledgements and go offline.
 *
 * It answers as the real host does where the daemon can tell (checked against `packages/host` by
 * `remote-host.test.ts`, which runs the real one): `import` answers 201; a `files` push is checked as a whole, so one
 * refused path (`doc/`, `sheet/`, `.artifact.json`, `history/`, `_agent/`) fails it with nothing written; a push that
 * changes the file the type reads its title from answers the new `title`; and an action run with `call` sends no
 * `files` event (the host does not echo the Link's own changes). What it leaves out: event ids are `ev_…` rather than
 * the real host's numbers (both are opaque to the daemon), and it keeps no version history.
 *
 * With {@link FakeHost.share} on it offers `link.share` as the real host does (`features.share`, the `share` scope a
 * device approval grants and a refresh keeps, `scope_missing` without it): an artifact's general access, one link per
 * role (made on first look), members and guests, with the real host's checks and refusals (`lan`, a bad access, a bad
 * member id, the owner as a member, an unknown guest, a guest's link off, a link above {@link FakeHost.linkMaxRole},
 * `public` while {@link FakeHost.publicAccess} is off). People it knows are in {@link FakeHost.people}.
 *
 * What it says for the account is steered with {@link FakeHost.capabilities} (`hello.capabilities`: a plan without
 * live artifacts refuses `import` with 403 `upgrade_required`), {@link FakeHost.guests} (`false`: links only for people
 * signed in) and {@link FakeHost.siteName} (`hello.site.name`). With {@link FakeHost.folders} (and `share`) on it
 * takes library folders shared from the computer (`link.folders`, `link.folders.stop`, `link.folder.share`) with the
 * real host's checks: the `share` scope for each, only the person's own artifacts (404), one folder per key.
 */

import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import type { CloudMember, GeneralAccess, LinkArtifact, LinkEvent, LinkFile, LinkWrite, LinkWriteResult, ShareGuest, ShareRole, ShareView } from '@openartifactsai/protocol';
import { parseTitleFrom, TITLE_FROM, valueAtPointer } from '../../type-server/src/title.ts';
import { readZip } from '../../type-server/src/unzip.ts';
import { writeZip } from '../../type-server/src/archive.ts';
import type { TypeName } from '../../type-server/src/types.ts';

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** Paths a `files` push may not write (as `linkWriteRefusal` on the real host). */
const REFUSED = /^(doc|sheet|history|_agent)(\/|$)|^\.artifact\.json$/;

/** The title an artifact's files hold (the file its type's `titleFrom` names), when the type has one. */
function titleOf(artifact: FakeArtifact): string | undefined {
  const spec = (TITLE_FROM as Record<string, string | undefined>)[artifact.type as TypeName];
  const from = spec ? parseTitleFrom(spec) : null;
  const bytes = from ? artifact.files.get(from.file) : undefined;
  if (!from || !bytes) return undefined;
  try {
    const value = valueAtPointer(JSON.parse(bytes.toString('utf8')), from.pointer);
    return typeof value === 'string' && value.trim() ? value.trim().slice(0, 200) : undefined;
  } catch {
    return undefined;
  }
}

/** A device sign-in on the fake host. */
export interface FakeDevice {
  deviceCode: string;
  userCode: string;
  state: 'pending' | 'approved' | 'denied';
  /** How many more polls are answered `slow_down`. */
  slowDowns: number;
  /** When each poll came (ms since the epoch). */
  polls: number[];
}

/** An artifact on the fake host. */
export interface FakeArtifact {
  id: string;
  type: string;
  title: string;
  files: Map<string, Buffer>;
}

/** A folder of the person's tree on the fake host, put from the computer (`link.folders`). */
export interface FakeFolder {
  id: string;
  /** The computer's folder id; `null` once stopped (no longer the computer's folder). */
  key: string | null;
  name: string;
  description: string;
  home: string | null;
  /** Subfolders: key → { site id, name, parent key }. */
  folders: Map<string, { id: string; name: string; parent: string | null }>;
  items: Array<{ artifact: string; folder: string | null }>;
  createdAt: string;
  updatedAt: string;
}

/** An artifact's sharing on the fake host. */
export interface FakeSharing {
  access: GeneralAccess;
  /** One link per role, made on first look. */
  links: Partial<Record<ShareRole, { on: boolean; token: string }>>;
  members: CloudMember[];
  guests: Array<ShareGuest & { link: ShareRole }>;
  settings: { viewersCanExport: boolean; editorsCanAskAgent: boolean };
}

const ROLES: readonly ShareRole[] = ['viewer', 'commenter', 'editor'];
const ROLE_RANK: Record<ShareRole, number> = { viewer: 0, commenter: 1, editor: 2 };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** What a `link.call` handler gets; what it returns is the answer, what it throws becomes `{code, message}`. */
export type CallHandler = (id: string, action: string, args: Record<string, unknown>) => unknown;

/** An event to send, its id given by the host when left out. */
export type NewLinkEvent = LinkEvent extends infer E ? (E extends LinkEvent ? Omit<E, 'id'> & { id?: string } : never) : never;

/** A failure a call handler throws, answered with its status. */
export class HostFailure extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** The fake host. Start it with {@link FakeHost.start}. */
export class FakeHost {
  url = '';
  private server: Server | null = null;
  private readonly sockets = new Set<Socket>();
  private readonly streams = new Set<ServerResponse>();
  readonly user = { id: 'u_kim', name: 'Kim' };
  readonly devices = new Map<string, FakeDevice>();
  /** Access token -> when it runs out (ms). */
  readonly accessTokens = new Map<string, number>();
  readonly refreshTokens = new Set<string>();
  readonly artifacts = new Map<string, FakeArtifact>();
  readonly events: LinkEvent[] = [];
  readonly acked = new Set<string>();
  /** Every `link.ack` body's ids, in order. */
  readonly ackLog: string[][] = [];
  /** The `after` of every `link.events` connection (`null`: none given). */
  readonly connects: Array<string | null> = [];
  /** Every write a `link.files` POST was sent. */
  readonly writes: LinkWrite[] = [];
  /** Every `link.call`. */
  readonly calls: Array<{ id: string; action: string; args: Record<string, unknown> }> = [];
  /** Refresh-token trades. */
  refreshes = 0;
  /** Seconds an access token lasts. */
  accessTtl = 3600;
  /** How long a refresh-token trade takes, ms (so concurrent callers overlap). */
  refreshDelayMs = 0;
  /** Seconds between device polls, as the host asks. */
  interval = 0.05;
  /** Unreachable: every connection is dropped at once. */
  offline = false;
  /** The id of every `link.manifest` asked for, in order. */
  readonly manifests: string[] = [];
  /** `link.events` answers 500: the site is up, but its event stream is not. */
  failStreams = false;
  /** `link.ack` answers 500. */
  failAck = false;
  /** Acknowledgements refused while {@link failAck} was set. */
  failedAcks = 0;
  onCall: CallHandler = (_id, action) => ({ ok: true, action });
  /** Runs page artifacts: `hello` says `features.pages`, and `link.capabilities` answers. */
  pages = false;
  /** Keeps where requests stand: `hello` says `features.requests`, and `link.requests` answers. */
  follows = true;
  /** Every state a `link.requests` body carried, in order. */
  readonly requestStates: Array<{ artifact: string; id: string; kind: string; state: string }> = [];
  /** `link.requests` answers 500 this many more times. */
  failRequests = 0;
  /** The ids of the events acknowledged as followed (`follows: true`). */
  readonly followed = new Set<string>();
  /** Every `link.capabilities` body, in order. */
  readonly capabilityLog: Array<{ id: string; capabilities: Record<string, unknown> }> = [];
  /** Offers `link.share`: `hello` says `features.share`, and a device approval grants the `share` scope. */
  share = false;
  /** The scopes a device approval grants; unset: `link`, and `share` while {@link share} is on. */
  deviceScopes: string[] | null = null;
  /** The scopes of each token (access and refresh); a refresh keeps them. */
  readonly scopes = new Map<string, string[]>();
  /** Each artifact's sharing (`link.share`). */
  readonly sharing = new Map<string, FakeSharing>();
  /** Every `link.share` change, in order. */
  readonly shareChanges: Array<Record<string, unknown>> = [];
  /** `OA_PUBLIC_ACCESS`: `public` may be set. */
  publicAccess = true;
  /** `OA_LINK_MAX_ROLE`: the widest role a link may give. */
  linkMaxRole: ShareRole = 'editor';
  /** People the host knows (`user:<id>` members). */
  readonly people = new Map<string, { id: string; name: string; email?: string }>([['u_ann', { id: 'u_ann', name: 'Ann', email: 'ann@example.com' }]]);
  /** `link.share` waits this long before it answers (a slow site). */
  shareDelayMs = 0;
  /**
   * `hello.capabilities` (a `SiteAccountCaps`): what the site says for this account. `{ live: null, upgrade: {…} }`: a
   * plan without live artifacts, whose `import` is then refused with 403 `upgrade_required`. `null`: none said.
   */
  capabilities: Record<string, unknown> | null = null;
  /** `false`: a link works only for people signed in (`OA_GUESTS=false`); said in `hello.capabilities.live.guests`. */
  guests = true;
  /** `hello.site.name`: the name the site gives itself. */
  siteName: string | null = null;
  /** Takes library folders from the computer (`features.folders`, with {@link share}). */
  folders = false;
  /** The folders put from the computer, by their id on the site. */
  readonly siteFolders = new Map<string, FakeFolder>();
  /** Every `link.folders` body, in order. */
  readonly folderPuts: Array<Record<string, unknown>> = [];
  /** Every artifact id a `link.folders` put named in `remove`, in order. */
  readonly removedFromFolders: string[] = [];
  /** `<folder id> <artifact id>`: what the computer filed in a folder and has not removed. */
  private readonly filedByComputer = new Set<string>();
  /** `link.unpublish` answers 500 this many more times. */
  failUnpublish = 0;
  /**
   * The daily database quota is spent until then (ms since the epoch): every write is answered 503 `quota_exceeded`
   * with `Retry-After`, as the real host does for D1's free-tier row-write limit; reads still work. 0: not spent.
   */
  quotaUntil = 0;
  /** Writes refused for the spent quota. */
  quotaRefusals = 0;
  /** Like D1: a token rotation is a write too, so with this a refresh is refused while the quota is spent. */
  quotaToken = false;
  /** Like D1: with this, an event's acknowledgement (a write) is refused too while the quota is spent. */
  quotaAck = false;
  /** The artifacts the person removed on the host (its trash): a `restore` puts one back. */
  readonly trash = new Map<string, FakeArtifact>();
  /** Every `link.export` id, in order. */
  readonly exports: string[] = [];
  private serial = 0;

  /** Listens on a free port of 127.0.0.1. */
  async start(): Promise<this> {
    this.server = createServer((req, res) => void this.handle(req, res));
    this.server.on('connection', (socket: Socket) => {
      if (this.offline) {
        socket.destroy();
        return;
      }
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
    });
    await new Promise<void>((done) => this.server!.listen(0, '127.0.0.1', done));
    this.url = `http://127.0.0.1:${(this.server!.address() as { port: number }).port}`;
    return this;
  }

  close(): void {
    for (const socket of this.sockets) socket.destroy();
    this.server?.close();
  }

  /** Goes offline (dropping every connection, the event streams too) or comes back. */
  setOffline(offline: boolean): void {
    this.offline = offline;
    if (offline) {
      for (const socket of this.sockets) socket.destroy();
      this.streams.clear();
    }
  }

  /** Closes the open event streams (the daemon should connect again). */
  dropStreams(): void {
    for (const res of this.streams) res.destroy();
    this.streams.clear();
  }

  /** Open event streams. */
  get streamCount(): number {
    return this.streams.size;
  }

  /** The newest device sign-in. */
  lastDevice(): FakeDevice | undefined {
    return [...this.devices.values()].at(-1);
  }

  /** Makes every access token run out now. */
  expireAccessTokens(): void {
    for (const token of this.accessTokens.keys()) this.accessTokens.set(token, 0);
  }

  /** Makes every refresh token worthless (the person signed this computer out). */
  revokeRefreshTokens(): void {
    this.refreshTokens.clear();
    this.accessTokens.clear();
  }

  /** Sends an event (now on the open streams, and to the next connections until acknowledged). */
  emit(event: NewLinkEvent): LinkEvent {
    const full = { ...event, id: event.id ?? `ev_${String(++this.serial).padStart(4, '0')}` } as LinkEvent;
    this.events.push(full);
    for (const res of this.streams) this.send(res, full);
    return full;
  }

  /** A person changes (or, with `null`, deletes) a file on the host; a `files` event says so. */
  edit(id: string, path: string, content: string | null, author = 'user:u_kim'): LinkEvent {
    const artifact = this.artifacts.get(id);
    if (!artifact) throw new Error(`no artifact ${id}`);
    if (content === null) artifact.files.delete(path);
    else artifact.files.set(path, Buffer.from(content));
    return this.emit({ type: 'files', artifact: id, author, paths: [path] });
  }

  /** The person makes an artifact on the site itself (a hosted agent, the browser): no event names it to this computer yet. */
  make(id: string, type: string, title: string, files: Record<string, string>): FakeArtifact {
    const artifact: FakeArtifact = { id, type, title, files: new Map(Object.entries(files).map(([p, t]) => [p, Buffer.from(t)])) };
    this.artifacts.set(id, artifact);
    return artifact;
  }

  /** The person deletes an artifact on the site (its trash there); with `event`, the stream says so. */
  remove(id: string, event = true): void {
    const artifact = this.artifacts.get(id);
    if (!artifact) throw new Error(`no artifact ${id}`);
    this.artifacts.delete(id);
    this.trash.set(id, artifact);
    if (event) this.emit({ type: 'artifact', artifact: id, removed: true });
  }

  /** The person puts an artifact back from the site's trash. */
  restore(id: string): void {
    const artifact = this.trash.get(id);
    if (!artifact) throw new Error(`no trashed artifact ${id}`);
    this.trash.delete(id);
    this.artifacts.set(id, artifact);
    this.emit({ type: 'artifact', artifact: id, title: artifact.title });
  }

  /** A file's text on the host, `null` when there is none. */
  text(id: string, path: string): string | null {
    return this.artifacts.get(id)?.files.get(path)?.toString('utf8') ?? null;
  }

  private manifestFiles(artifact: FakeArtifact): Record<string, LinkFile> {
    const out: Record<string, LinkFile> = {};
    for (const [path, bytes] of artifact.files) out[path] = { etag: sha256(bytes), size: bytes.length };
    return out;
  }

  /** A guest who joined an artifact through its `role` link (as a person opening it would). */
  addGuest(id: string, role: ShareRole, name = 'Guest'): string {
    const sharing = this.sharingOf(id);
    const guest = { id: `g_${randomBytes(4).toString('hex')}`, name, role, joined: new Date().toISOString(), online: false, active: !!sharing.links[role]?.on && sharing.access !== 'restricted', link: role };
    sharing.guests.push(guest);
    return guest.id;
  }

  private sharingOf(id: string): FakeSharing {
    let sharing = this.sharing.get(id);
    if (!sharing) {
      // A newly published artifact starts restricted, its links made and off.
      sharing = { access: 'restricted', links: {}, members: [], guests: [], settings: { viewersCanExport: true, editorsCanAskAgent: true } };
      this.sharing.set(id, sharing);
    }
    for (const role of ROLES) sharing.links[role] ??= { on: false, token: randomBytes(8).toString('hex') };
    return sharing;
  }

  private shareView(id: string): ShareView {
    const sharing = this.sharingOf(id);
    const links: ShareView['links'] = {};
    for (const role of ROLES) {
      if (ROLE_RANK[role] > ROLE_RANK[this.linkMaxRole]) continue;
      const link = sharing.links[role]!;
      links[role] = { on: link.on, url: `${this.url}/s/${link.token}` };
    }
    const linksOn = sharing.access !== 'restricted';
    return {
      lan: false,
      links,
      guests: sharing.guests.map(({ link, ...guest }) => ({ ...guest, active: !!sharing.links[link]?.on && linksOn })),
      cloud: { url: `${this.url}/${this.siteFolders.has(id) ? 'f' : 'a'}/${id}`, access: sharing.access, owner: { id: this.user.id, name: this.user.name }, members: sharing.members.map((m) => ({ ...m })), canManage: true, settings: { ...sharing.settings } },
    };
  }

  /** Checks and applies a `link.share` change as the real host does; a refusal is thrown as a {@link HostFailure}. */
  private changeSharing(id: string, body: Record<string, unknown>): void {
    const invalid = (message: string): HostFailure => new HostFailure(400, 'invalid_argument', message);
    const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
    const isRole = (value: unknown): value is ShareRole => ROLES.includes(value as ShareRole);
    const sharing = this.sharingOf(id);
    const steps: Array<() => void> = [];
    if (body.lan !== undefined) {
      if (body.lan === true) throw new HostFailure(400, 'unsupported', 'A cloud host has no local network sharing.');
      if (body.lan !== false) throw invalid('lan is true or false.');
    }
    if (body.access !== undefined) {
      const access = body.access;
      if (access !== 'restricted' && access !== 'link' && access !== 'public') throw invalid('access is restricted, link or public.');
      if (access === 'public' && !this.publicAccess) throw new HostFailure(403, 'not_granted', 'This host does not allow public artifacts.');
      steps.push(() => (sharing.access = access));
    }
    if (body.members !== undefined) {
      if (!isRecord(body.members)) throw invalid('members is {<member id>: role or null}.');
      for (const [member, role] of Object.entries(body.members)) {
        if (role !== null && !isRole(role)) throw invalid('A member role is editor, commenter or viewer (null removes them).');
        const at = member.indexOf(':');
        const kind = at > 0 ? member.slice(0, at) : '';
        const value = at > 0 ? member.slice(at + 1) : '';
        let entry: CloudMember;
        if (kind === 'user') {
          const person = this.people.get(value);
          if (value === this.user.id) throw invalid('The owner is not a member: they always have access.');
          if (!person) throw invalid(`No person ${member}.`);
          entry = { id: `user:${person.id}`, kind: 'user', label: person.name, ...(person.email ? { email: person.email } : {}), role: role ?? 'viewer' };
        } else if (kind === 'email') {
          if (!EMAIL.test(value.trim())) throw invalid(`Not an email address: ${value}.`);
          entry = { id: `email:${value.trim().toLowerCase()}`, kind: 'email', label: value.trim().toLowerCase(), email: value.trim().toLowerCase(), role: role ?? 'viewer' };
        } else if (kind === 'domain') {
          if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(value.replace(/^@/, ''))) throw invalid(`Not a domain: ${value}.`);
          entry = { id: `domain:${value.replace(/^@/, '').toLowerCase()}`, kind: 'domain', label: value.replace(/^@/, '').toLowerCase(), role: role ?? 'viewer' };
        } else throw invalid(`Not a member id: ${member} (user:, email:, domain: or group:).`);
        steps.push(() => {
          sharing.members = sharing.members.filter((m) => m.id !== entry.id);
          if (role !== null) sharing.members.push(entry);
        });
      }
    }
    if (body.settings !== undefined) {
      if (!isRecord(body.settings)) throw invalid('settings is {viewersCanExport?, editorsCanAskAgent?}.');
      for (const [name, on] of Object.entries(body.settings)) {
        if ((name !== 'viewersCanExport' && name !== 'editorsCanAskAgent') || typeof on !== 'boolean') throw invalid('settings is {viewersCanExport?, editorsCanAskAgent?} with true or false.');
        steps.push(() => (sharing.settings[name as 'viewersCanExport'] = on));
      }
    }
    const turnedOn = new Set<ShareRole>();
    if (body.links !== undefined) {
      if (!isRecord(body.links)) throw invalid('links is {editor|commenter|viewer: boolean}.');
      for (const [role, on] of Object.entries(body.links)) {
        if (!isRole(role) || typeof on !== 'boolean') throw invalid('links is {editor|commenter|viewer: boolean}.');
        if (on && ROLE_RANK[role] > ROLE_RANK[this.linkMaxRole]) throw new HostFailure(403, 'not_granted', `Links on this host give at most ${this.linkMaxRole}.`);
        if (on) turnedOn.add(role);
        steps.push(() => (sharing.links[role]!.on = on));
      }
    }
    if (body.reset !== undefined) {
      const roles: unknown[] = Array.isArray(body.reset) ? body.reset : [body.reset];
      for (const role of roles) {
        if (!isRole(role)) throw invalid('reset lists editor, commenter or viewer.');
        steps.push(() => {
          sharing.links[role]!.token = randomBytes(8).toString('hex');
          sharing.guests = sharing.guests.filter((g) => g.link !== role);
        });
      }
    }
    if (body.guests !== undefined) {
      if (!isRecord(body.guests)) throw invalid('guests is {<guest id>: role or null}.');
      for (const [guestId, role] of Object.entries(body.guests)) {
        const guest = sharing.guests.find((g) => g.id === guestId);
        if (!guest) throw new HostFailure(404, 'not_found', `No guest ${guestId}.`);
        if (role === null) {
          steps.push(() => (sharing.guests = sharing.guests.filter((g) => g.id !== guestId)));
          continue;
        }
        if (!isRole(role)) throw invalid('A guest role is editor, commenter or viewer (null removes them).');
        if (!turnedOn.has(role) && !sharing.links[role]?.on) throw new HostFailure(409, 'conflict', `The ${role} link is off.`);
        steps.push(() => {
          guest.link = role;
          guest.role = role;
        });
      }
    }
    for (const step of steps) step();
  }

  /** `hello.capabilities`: {@link capabilities}, else the live caps with `guests: false` while {@link guests} is off. */
  private helloCapabilities(): Record<string, unknown> | null {
    if (this.capabilities) return this.capabilities;
    if (this.guests) return null;
    return { live: { access: ['restricted', 'link', 'public'], roles: ['viewer', 'commenter', 'editor'], people: ['user', 'email'], ...(this.folders ? { folders: true } : {}), guests: false } };
  }

  /** `link.folders`, `link.folders.stop` and `link.folder.share`, with the real host's checks. */
  private folderRoute(
    route: string,
    req: IncomingMessage,
    url: URL,
    bearer: string,
    body: () => Record<string, unknown>,
    json: (status: number, body: unknown) => void,
    fail: (status: number, code: string, message: string) => void,
  ): void {
    if (!this.share || !this.folders) return fail(404, 'not_found', `${route}: no such route`);
    if (!(this.scopes.get(bearer) ?? []).includes('share')) {
      return json(403, { code: 'scope_missing', message: 'This computer was connected to the site before it could change sharing from here, so it may not.' });
    }
    const byKey = (key: unknown): FakeFolder | null => [...this.siteFolders.values()].find((f) => typeof key === 'string' && f.key === key) ?? null;
    if (route === 'folders') {
      const ask = body();
      this.folderPuts.push(ask);
      if (typeof ask.key !== 'string' || !ask.key || typeof ask.name !== 'string' || !Array.isArray(ask.folders) || !Array.isArray(ask.items)) {
        return fail(400, 'invalid_argument', 'key, name, folders and items.');
      }
      const subs = ask.folders as Array<{ key: string; name: string; parent: string | null }>;
      const keys = new Set(subs.map((f) => f.key));
      for (const sub of subs) if (sub.parent !== null && !keys.has(sub.parent)) return fail(400, 'invalid_argument', `Unknown parent ${sub.parent}.`);
      const items = ask.items as Array<{ artifact: string; folder: string | null }>;
      for (const item of items) {
        if (!this.artifacts.has(item.artifact)) return fail(404, 'not_found', `No artifact ${item.artifact} of yours on this site.`);
        if (item.folder !== null && !keys.has(item.folder)) return fail(400, 'invalid_argument', `Unknown folder ${item.folder}.`);
      }
      const now = new Date().toISOString();
      let folder = byKey(ask.key);
      const created = !folder;
      if (!folder) {
        folder = { id: `fld_${randomBytes(6).toString('hex')}`, key: ask.key, name: ask.name, description: '', home: null, folders: new Map(), items: [], createdAt: now, updatedAt: now };
        this.siteFolders.set(folder.id, folder);
        const access = ask.access as { general?: unknown; role?: unknown } | undefined;
        if (access?.general === 'link' || access?.general === 'restricted') {
          const sharing = this.sharingOf(folder.id);
          sharing.access = access.general;
        }
      }
      // `remove`: filed here before, in the folder no longer; each still in it goes to the top level.
      const removed = Array.isArray(ask.remove) ? (ask.remove as unknown[]).filter((r): r is string => typeof r === 'string') : [];
      this.removedFromFolders.push(...removed);
      const kept = new Map<string, { id: string; name: string; parent: string | null }>();
      for (const sub of subs) kept.set(sub.key, { id: folder.folders.get(sub.key)?.id ?? `fld_${randomBytes(6).toString('hex')}`, name: sub.name, parent: sub.parent });
      Object.assign(folder, {
        name: ask.name,
        description: typeof ask.description === 'string' ? ask.description : '',
        home: typeof ask.home === 'string' ? ask.home : null,
        folders: kept,
        items: [
          ...items.map((i) => ({ artifact: i.artifact, folder: i.folder })),
          // What the computer did not list and did not remove stays (others' and what it never filed).
          ...folder.items.filter((i) => !items.some((n) => n.artifact === i.artifact) && !removed.includes(i.artifact) && !this.filedByComputer.has(`${folder!.id} ${i.artifact}`)),
        ],
        updatedAt: now,
      });
      for (const i of items) this.filedByComputer.add(`${folder.id} ${i.artifact}`);
      for (const r of removed) this.filedByComputer.delete(`${folder.id} ${r}`);
      return json(created ? 201 : 200, { folder: { id: folder.id, url: `${this.url}/f/${folder.id}` }, folders: Object.fromEntries([...kept].map(([key, sub]) => [key, sub.id])), created });
    }
    if (route === 'folders.stop') {
      const folder = byKey(body().key);
      if (!folder) return fail(404, 'not_found', 'No such folder of yours on this site.');
      folder.key = null;
      this.sharing.delete(folder.id);
      return json(200, {});
    }
    // folder.share
    const id = req.method === 'GET' ? url.searchParams.get('id') : body().id;
    const folder = typeof id === 'string' ? this.siteFolders.get(id) : undefined;
    if (!folder) return fail(404, 'not_found', 'No such folder of yours on this site.');
    const view = (): Record<string, unknown> => {
      const v = this.shareView(folder.id) as unknown as { links: unknown; cloud: Record<string, unknown> };
      return { id: folder.id, name: folder.name, links: v.links, cloud: { ...v.cloud }, inherited: [] };
    };
    if (req.method === 'GET') return json(200, view());
    const ask = body();
    if (ask.access === 'public') return fail(400, 'invalid_argument', 'A folder is restricted or link.');
    try {
      this.changeSharing(folder.id, ask);
    } catch (error) {
      if (error instanceof HostFailure) return fail(error.status, error.code, error.message);
      throw error;
    }
    this.shareChanges.push(ask);
    return json(200, view());
  }

  private issue(scopes: string[] = ['link']): { access_token: string; refresh_token: string; expires_in: number; user: { id: string; name: string } } {
    const access = `at_${randomBytes(8).toString('hex')}`;
    const refresh = `rt_${randomBytes(8).toString('hex')}`;
    this.accessTokens.set(access, Date.now() + this.accessTtl * 1000);
    this.refreshTokens.add(refresh);
    this.scopes.set(access, scopes);
    this.scopes.set(refresh, scopes);
    return { access_token: access, refresh_token: refresh, expires_in: this.accessTtl, user: this.user };
  }

  private send(res: ServerResponse, event: LinkEvent): void {
    res.write(`id: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`);
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks);
    const url = new URL(req.url ?? '/', this.url);
    const json = (status: number, body: unknown): void => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const fail = (status: number, code: string, message: string): void => json(status, { code, message });
    const body = (): Record<string, unknown> => (raw.length ? (JSON.parse(raw.toString('utf8')) as Record<string, unknown>) : {});
    // What an Open Artifacts site answers at its health address: what a client reads to know it runs Link.
    if (url.pathname === '/__open-artifacts/health' && req.method === 'GET') return json(200, { openArtifacts: 1, ok: true });
    const prefix = '/api/open-artifacts.link.';
    if (!url.pathname.startsWith(prefix)) return fail(404, 'not_found', 'no such route');
    const route = url.pathname.slice(prefix.length);

    if (route === 'device') {
      const device: FakeDevice = { deviceCode: `dc_${randomBytes(6).toString('hex')}`, userCode: `ABCD-${String(this.devices.size + 1).padStart(4, '0')}`, state: 'pending', slowDowns: 0, polls: [] };
      this.devices.set(device.deviceCode, device);
      return json(200, {
        device_code: device.deviceCode,
        user_code: device.userCode,
        verification_uri: `${this.url}/link`,
        verification_uri_complete: `${this.url}/link?code=${device.userCode}`,
        expires_in: 600,
        interval: this.interval,
      });
    }
    if (route === 'token') {
      const ask = body();
      if (ask.grant_type === 'device_code') {
        const device = this.devices.get(String(ask.device_code));
        if (!device) return json(400, { error: 'expired_token' });
        device.polls.push(Date.now());
        if (device.slowDowns > 0) {
          device.slowDowns--;
          return json(400, { error: 'slow_down' });
        }
        if (device.state === 'denied') return json(400, { error: 'access_denied', error_description: 'The person refused.' });
        if (device.state === 'pending') return json(400, { error: 'authorization_pending' });
        this.devices.delete(device.deviceCode);
        return json(200, this.issue(this.deviceScopes ?? (this.share ? ['link', 'share'] : ['link'])));
      }
      if (ask.grant_type === 'refresh_token') {
        const token = String(ask.refresh_token);
        if (this.quotaToken && this.quotaUntil > Date.now()) {
          this.quotaRefusals++;
          const seconds = Math.max(1, Math.ceil((this.quotaUntil - Date.now()) / 1000));
          res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': String(seconds) });
          return void res.end(JSON.stringify({ code: 'quota_exceeded', message: 'The site has used up its daily database quota.' }));
        }
        if (!this.refreshTokens.has(token)) return json(400, { error: 'expired_token', error_description: 'Sign in again.' });
        this.refreshTokens.delete(token);
        this.refreshes++;
        if (this.refreshDelayMs) await new Promise((done) => setTimeout(done, this.refreshDelayMs));
        // A refresh keeps the token's scopes: it never adds one.
        return json(200, this.issue(this.scopes.get(token) ?? ['link']));
      }
      return json(400, { error: 'access_denied' });
    }

    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
    const until = this.accessTokens.get(bearer);
    if (!until || until <= Date.now()) return fail(401, 'unauthorized', 'Sign in.');

    if (this.quotaUntil > Date.now() && req.method !== 'GET' && (route !== 'ack' || this.quotaAck)) {
      this.quotaRefusals++;
      const seconds = Math.max(1, Math.ceil((this.quotaUntil - Date.now()) / 1000));
      res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': String(seconds) });
      res.end(JSON.stringify({ code: 'quota_exceeded', message: 'The site has used up its daily database quota.', current: { retry_after: seconds } }));
      return;
    }
    switch (route) {
      case 'artifacts':
        return json(200, { artifacts: [...this.artifacts.values()].map((a) => ({ id: a.id, url: `${this.url}/a/${a.id}`, type: a.type, title: a.title })) });
      case 'export': {
        const id = url.searchParams.get('id') ?? '';
        const artifact = this.artifacts.get(id);
        if (!artifact) return fail(404, 'not_found', 'No such artifact.');
        this.exports.push(id);
        const at = new Date();
        const entry = (path: string, data: Uint8Array) => ({ name: `${id}/${path}`, file: '', data, size: data.length, mode: 0o644, mtime: at });
        const entries = [entry('.artifact.json', Buffer.from(JSON.stringify({ type: artifact.type, id }))), ...[...artifact.files].map(([path, bytes]) => entry(path, bytes))];
        const chunks: Buffer[] = [];
        await writeZip(entries, async (chunk) => void chunks.push(chunk));
        const zip = Buffer.concat(chunks);
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': String(zip.length) });
        res.end(zip);
        return;
      }
      case 'hello':
        return json(200, {
          openArtifacts: 1,
          version: '0.12.3',
          user: this.user,
          limits: { maxBodyBytes: 50 << 20, maxFileBytes: 20 << 20 },
          ...(this.pages || this.follows || this.share ? { features: { ...(this.pages ? { pages: 1 } : {}), ...(this.follows ? { requests: 1 } : {}), ...(this.share ? { share: 1 } : {}), ...(this.share && this.folders ? { folders: 1 } : {}) } } : {}),
          ...(this.helloCapabilities() ? { capabilities: this.helloCapabilities() } : {}),
          ...(this.siteName ? { site: { name: this.siteName } } : {}),
          scopes: this.scopes.get(bearer) ?? ['link'],
        });
      case 'folders':
      case 'folders.stop':
      case 'folder.share':
        return this.folderRoute(route, req, url, bearer, body, json, fail);
      case 'share': {
        if (!this.share) return fail(404, 'not_found', `${route}: no such route`);
        if (!(this.scopes.get(bearer) ?? []).includes('share')) {
          return json(403, { code: 'scope_missing', message: 'This computer was connected to the site before it could change sharing from here, so it may not.', fix: 'Connect this computer to the site again (and approve it): the approval lets it change the sharing of your artifacts.' });
        }
        if (this.shareDelayMs) await new Promise((done) => setTimeout(done, this.shareDelayMs));
        if (req.method === 'GET') {
          const id = url.searchParams.get('id') ?? '';
          if (!this.artifacts.has(id)) return fail(404, 'not_found', 'No such artifact.');
          return json(200, this.shareView(id));
        }
        const ask = body();
        if (typeof ask.id !== 'string') return fail(400, 'invalid_argument', 'The body is {id, …changes} (a ShareRequest).');
        if (!this.artifacts.has(ask.id)) return fail(404, 'not_found', 'No such artifact.');
        try {
          this.changeSharing(ask.id, ask);
        } catch (error) {
          if (error instanceof HostFailure) return fail(error.status, error.code, error.message);
          throw error;
        }
        this.shareChanges.push(ask);
        return json(200, this.shareView(ask.id));
      }
      case 'requests': {
        if (!this.follows) return fail(404, 'not_found', `${route}: no such route`);
        if (this.failRequests > 0) {
          this.failRequests--;
          return fail(500, 'server_failed', 'The report failed.');
        }
        this.requestStates.push(...((body().states as Array<{ artifact: string; id: string; kind: string; state: string }>) ?? []));
        return json(200, {});
      }
      case 'capabilities': {
        if (!this.pages) return fail(404, 'not_found', `${route}: no such route`);
        const ask = body() as { id: string; capabilities: Record<string, unknown> };
        if (!this.artifacts.has(ask.id)) return fail(404, 'not_found', 'No such artifact.');
        this.capabilityLog.push(ask);
        return json(200, {});
      }
      case 'import': {
        const id = url.searchParams.get('id') ?? '';
        if (this.capabilities && this.capabilities.live === null) {
          return json(403, { code: 'upgrade_required', message: 'Live artifacts need another plan.', current: { url: `${this.url}/upgrade` } });
        }
        if (this.artifacts.has(id)) return fail(409, 'conflict', `${id} is here already.`);
        const files = new Map<string, Buffer>();
        for (const [name, read] of readZip(raw, 100 << 20)) {
          const path = name.split('/').slice(1).join('/');
          if (path && !path.endsWith('/')) files.set(path, read());
        }
        const artifact: FakeArtifact = { id, type: url.searchParams.get('type') ?? '', title: url.searchParams.get('title') ?? '', files };
        // As the real host: the title the content declares wins over the one in the query.
        artifact.title = titleOf(artifact) ?? artifact.title;
        this.artifacts.set(id, artifact);
        return json(201, { id, url: `${this.url}/a/${id}`, type: artifact.type, title: artifact.title, files: this.manifestFiles(artifact) } satisfies LinkArtifact);
      }
      case 'manifest': {
        this.manifests.push(url.searchParams.get('id') ?? '');
        const artifact = this.artifacts.get(url.searchParams.get('id') ?? '');
        if (!artifact) return fail(404, 'not_found', 'No such artifact.');
        return json(200, { id: artifact.id, title: artifact.title, files: this.manifestFiles(artifact) });
      }
      case 'files': {
        if (req.method === 'GET') {
          const bytes = this.artifacts.get(url.searchParams.get('id') ?? '')?.files.get(url.searchParams.get('path') ?? '');
          if (!bytes) return fail(404, 'not_found', 'No such file.');
          res.writeHead(200, { 'Content-Type': 'application/octet-stream', ETag: `"${sha256(bytes)}"` });
          res.end(bytes);
          return;
        }
        const ask = body() as { id?: string; writes?: LinkWrite[] };
        const artifact = this.artifacts.get(String(ask.id));
        if (!artifact) return fail(404, 'not_found', 'No such artifact.');
        const results: LinkWriteResult[] = [];
        // Checked as a whole first: one refused path fails the push, and nothing is written.
        const refused = (ask.writes ?? []).find((write) => REFUSED.test(write.path));
        if (refused) {
          this.writes.push(...(ask.writes ?? []));
          return fail(400, 'invalid_argument', `${refused.path}: a sync never writes it.`);
        }
        for (const write of ask.writes ?? []) {
          this.writes.push(write);
          const have = artifact.files.get(write.path);
          const etag = have ? sha256(have) : null;
          if (write.if_match !== undefined && write.if_match !== etag) {
            results.push({ path: write.path, conflict: true, etag });
            continue;
          }
          if (write.content === null) {
            artifact.files.delete(write.path);
            results.push({ path: write.path, etag: null });
          } else {
            const bytes = Buffer.from(write.content, 'base64');
            artifact.files.set(write.path, bytes);
            results.push({ path: write.path, etag: sha256(bytes) });
          }
        }
        const title = titleOf(artifact);
        if (title && title !== artifact.title && results.some((result) => !('conflict' in result))) {
          artifact.title = title;
          return json(200, { results, title });
        }
        return json(200, { results });
      }
      case 'events': {
        if (this.failStreams) return fail(500, 'server_failed', 'The event stream failed.');
        const after = url.searchParams.get('after');
        this.connects.push(after);
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
        res.write(': hello\n\n');
        const from = after ? this.events.findIndex((e) => e.id === after) + 1 : 0;
        for (const event of this.events.slice(from)) if (!this.acked.has(event.id)) this.send(res, event);
        this.streams.add(res);
        res.on('close', () => this.streams.delete(res));
        return;
      }
      case 'ack': {
        if (this.failAck) {
          this.failedAcks++;
          return fail(500, 'server_failed', 'The ack failed.');
        }
        const ids = (body().ids as string[]) ?? [];
        this.ackLog.push(ids);
        for (const id of ids) this.acked.add(id);
        if (body().follows === true) for (const id of ids) this.followed.add(id);
        return json(200, {});
      }
      case 'call': {
        const ask = body() as { id: string; action: string; args: Record<string, unknown> };
        this.calls.push(ask);
        if (!this.artifacts.has(ask.id)) return fail(404, 'not_found', 'No such artifact.');
        try {
          return json(200, await this.onCall(ask.id, ask.action, ask.args ?? {}));
        } catch (error) {
          const failure = error instanceof HostFailure ? error : new HostFailure(500, 'server_failed', String((error as Error)?.message ?? error));
          return fail(failure.status, failure.code, failure.message);
        }
      }
      case 'unpublish': {
        if (this.failUnpublish > 0) {
          this.failUnpublish--;
          return fail(500, 'server_failed', 'The unpublish failed.');
        }
        const id = String(body().id);
        const gone = this.artifacts.get(id);
        if (!gone || !this.artifacts.delete(id)) return fail(404, 'not_found', 'No such artifact.');
        this.trash.set(id, gone);
        this.sharing.delete(id);
        return json(200, {});
      }
      default:
        return fail(404, 'not_found', `${route}: no such route`);
    }
  }
}
