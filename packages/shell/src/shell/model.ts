/**
 * The Shell's pure logic: what the bar shows for a given state. No DOM, no
 * store, so it runs under `node --test`.
 */

import { ELEMENT_FRAGMENT, INLINE_VIEW_FRAGMENT, LEGACY_SHELL_PARAMS, SLIDE_FRAGMENT, TAKE_OVER_OTHER_HOME, adoptLegacyEnvelope, hostToShellOf, type ArtifactRequest, type RequestState, type SessionModelChoice, type SessionModelsResult } from '@openartifactsai/protocol';
import {
  CHROME_PEER_KEY,
  FRAME_DENIED_REASONS,
  MAX_CHROME_PEERS,
  SHELL_PARAMS,
  type ArtifactView,
  type ChromeAction,
  type ChromeCommand,
  type ChromeFormat,
  type ChromePeer,
  type ChromeRenameState,
  type ChromeReport,
  type ChromeSaved,
  type ChromeWhy,
  type FrameDeniedReason,
  type HarnessesResponse,
  type HostCaps,
  type HostDestination,
  type HostTheme,
  type HostToShell,
  type ShellToHost,
  type ShareGuest,
  type ShareRole,
  type ShareView,
  type ShellBoot,
  type TranslateStatus,
} from '@openartifactsai/protocol';
import { isCloudShared } from '../lib/cloud.ts';

/** A session the person can hand an artifact no session owns to (the Ask pane). */
export interface AssignableSession {
  /** Its key, for `artifacts.assign`. */
  key: string;
  /** Its app's name and the session's title (or id). */
  label: string;
  running: boolean;
  /** When the daemon last heard from it: only for one that is not online and is woken to take the artifact. */
  seenAt?: string;
}

/**
 * The sessions seen lately that are not online but that the daemon can wake (`recent`): the app's name, then the
 * session's title, else the folder it works in, else the start of its id. In the daemon's order: the latest first.
 */
export function recentSessions(info: Pick<HarnessesResponse, 'harnesses' | 'recent'> | null | undefined): AssignableSession[] {
  if (!info?.recent) return [];
  const titles = new Map(info.harnesses.map((h) => [h.name, h.title || h.name]));
  return info.recent
    .filter((s) => !!s?.key && !!s.session && !!s.harness)
    .map((s) => {
      const folder = (s.workspace ?? '').split(/[\\/]/).filter(Boolean).pop();
      return { key: s.key, label: `${s.harnessTitle || titles.get(s.harness) || s.harness} · ${s.title || folder || s.session.slice(0, 8)}`, running: false, seenAt: s.seenAt };
    });
}

/**
 * The sessions online now (`live`) that an artifact can be handed to, the busy ones first, then by name. A session
 * without an id (one known by its folder only) is not one to pick.
 */
export function assignableSessions(info: Pick<HarnessesResponse, 'harnesses' | 'sessions'> | null | undefined): AssignableSession[] {
  if (!info) return [];
  const titles = new Map(info.harnesses.map((h) => [h.name, h.title || h.name]));
  return info.sessions
    .filter((s) => s.live && !!s.session && !!s.key)
    .map((s) => ({ key: s.key, label: `${titles.get(s.harness) ?? s.harness} · ${s.title || s.session}`, running: s.status === 'running' }))
    .sort((a, b) => Number(b.running) - Number(a.running) || a.label.localeCompare(b.label));
}

/**
 * What the person pastes into an agent session to have it take over an artifact no session owns. It ends with
 * {@link TAKE_OVER_OTHER_HOME}: an agent on another home stops rather than adopt the folder.
 */
export function takeOverText(boot: Pick<ShellBoot, 'url' | 'title' | 'typeTitle' | 'root'>): string {
  return `Take over artifact ${boot.url} (${boot.typeTitle} "${boot.title}", folder ${boot.root}): call Artifact {action: "adopt", url: "${boot.url}"} for the type's instructions and the messages sent from its page, then read it before you change it. ${TAKE_OVER_OTHER_HOME}`;
}

/**
 * The empty artifact's hand-over prompt with what the person wrote it should be, before it (as `artifacts.create` puts
 * a `prompt` before it): the agent then has something to build. Nothing written: the prompt as it is.
 */
export function withBrief(brief: string, prompt: string): string {
  const said = brief.trim();
  return said ? `${said}\n\n${prompt}` : prompt;
}

/**
 * An app that can start a new session for an artifact: a connected one whose adapter said `caps.sessions.start`, or
 * one the daemon starts itself (`starters`).
 */
export interface StartableApp {
  /** Its adapter connection, or its `starters[].id`: what `artifacts.start` takes as `adapter`. */
  adapter: string;
  /** The app's harness name: what the person's last model choice there is kept under. */
  harness: string;
  /** The app's name. */
  label: string;
  /** It lists the models a new session can run on (`caps.sessions.models`): the person picks one, and its effort. */
  models: boolean;
}

/**
 * Who an artifact no session owns can be handed to now: the sessions online, the connected apps that can start a new
 * session for it, the sessions seen lately that the daemon can wake (`recent`), and the names of the connected agent
 * apps that offer none of these (one with a session online or a way to start one is not among them): the person
 * starts a session there and pastes the prompt.
 */
export interface HandOverChoices {
  sessions: AssignableSession[];
  apps: StartableApp[];
  recent: AssignableSession[];
  idle: string[];
}

/** {@link HandOverChoices} from what the daemon lists (`GET harnesses`). An app with two windows connected shows once. */
export function handOverChoices(info: Pick<HarnessesResponse, 'harnesses' | 'adapters' | 'sessions' | 'starters' | 'recent'> | null | undefined): HandOverChoices {
  const sessions = assignableSessions(info);
  if (!info) return { sessions, apps: [], recent: [], idle: [] };
  const titles = new Map(info.harnesses.map((h) => [h.name, h.title || h.name]));
  const online = new Set(info.sessions.filter((s) => s.live && !!s.session && !!s.key).map((s) => s.harness));
  const apps: StartableApp[] = [];
  const idle: string[] = [];
  const seen = new Set<string>();
  for (const adapter of info.adapters ?? []) {
    if (!adapter?.id || !adapter.harness || seen.has(adapter.harness)) continue;
    const starts = adapter.caps?.sessions?.start === true && !adapter.polling;
    // An agent app says how its agent reaches the tools; a host that only shows pages (a viewer app) says none.
    if (!starts && (adapter.caps?.tools === undefined || online.has(adapter.harness))) continue;
    seen.add(adapter.harness);
    const label = titles.get(adapter.harness) ?? adapter.harness;
    if (starts) apps.push({ adapter: adapter.id, harness: adapter.harness, label, models: adapter.caps?.sessions?.models === true });
    else idle.push(label);
  }
  // Apps the daemon starts a session of itself (their own command line): offered like the others, once per app, and
  // an app offered this way is not also named as one to paste the prompt into.
  for (const starter of info.starters ?? []) {
    if (!starter?.id || !starter.harness || apps.some((app) => app.harness === starter.harness)) continue;
    const label = starter.title || titles.get(starter.harness) || starter.harness;
    apps.push({ adapter: starter.id, harness: starter.harness, label, models: starter.models === true });
    const named = idle.indexOf(titles.get(starter.harness) ?? starter.harness);
    if (named >= 0) idle.splice(named, 1);
  }
  const byName = (a: string, b: string): number => a.localeCompare(b);
  return { sessions, apps: apps.sort((a, b) => byName(a.label, b.label)), recent: recentSessions(info), idle: idle.sort(byName) };
}

/** The value of a hand-over choice in the picker: a session's key, or an app that starts a new session. */
export const handOverValue = (choice: { session: string } | { adapter: string }): string => ('session' in choice ? `session:${choice.session}` : `app:${choice.adapter}`);

/**
 * The choice the picker holds: `chosen` while it is still offered, else the first session online, else the first app
 * (a new session), else the session seen last.
 */
export function handOverPick(choices: HandOverChoices, chosen: string): string {
  const values = [
    ...choices.sessions.map((s) => handOverValue({ session: s.key })),
    ...choices.apps.map((a) => handOverValue({ adapter: a.adapter })),
    ...choices.recent.map((s) => handOverValue({ session: s.key })),
  ];
  return values.includes(chosen) ? chosen : (values[0] ?? '');
}

/** The model a new session runs on and its reasoning effort, as the picker holds them (`''`: none to say). */
export interface ModelPick {
  model: string;
  effort: string;
}

/**
 * Whether the picker offers "the app's default" beside the listed models: the app lists models and names none of them
 * as its default, so only the app knows what a session starts on when no model is sent.
 */
export const offersAppDefault = (list: SessionModelsResult | null | undefined): boolean => !!list?.models.length && !list.default?.model;

/**
 * The model and effort the picker holds for a new session, from what the app lists. The model: `chosen` while the app
 * still lists it, else the app's default; an app that names no default starts on its own (no model is sent, see
 * {@link offersAppDefault}), and one whose default is not in its list on the first listed. The effort: `chosen` while
 * that model offers it, else the app's default effort when the model is its default model, else the model's own
 * default, else its first; none for a model that offers none. Nothing listed: nothing to say, and the session starts
 * on the app's default.
 */
export function modelPick(list: SessionModelsResult | null | undefined, chosen: Partial<ModelPick> = {}): ModelPick {
  const models = list?.models ?? [];
  const model = models.find((m) => m.id === chosen.model) ?? models.find((m) => m.id === list?.default?.model) ?? (offersAppDefault(list) ? undefined : models[0]);
  if (!model) return { model: '', effort: '' };
  const offers = (id: string | undefined): id is string => !!id && (model.efforts ?? []).some((e) => e.id === id);
  const effort = [chosen.model === model.id ? chosen.effort : undefined, list?.default?.model === model.id ? list.default.effort : undefined, model.defaultEffort, model.efforts?.[0]?.id].find(offers);
  return { model: model.id, effort: effort ?? '' };
}

/** The listed models under their headings, in the order listed; one group without a heading when none has one. */
export function modelGroups(list: SessionModelsResult | null | undefined): Array<{ group: string; models: SessionModelChoice[] }> {
  const groups: Array<{ group: string; models: SessionModelChoice[] }> = [];
  for (const model of list?.models ?? []) {
    const name = model.group ?? '';
    const group = groups.find((g) => g.group === name);
    if (group) group.models.push(model);
    else groups.push({ group: name, models: [model] });
  }
  return groups;
}

/** Where the Shell keeps the model and effort the person last started a session with, per app (`localStorage`, JSON). */
export const START_MODEL_KEY = 'open-artifacts-start-model';

/** The viewport width, px, from which the Ask pane shows beside the page; narrower, it lies over the page (`md`). */
export const ASK_BESIDE_MIN = 768;

/**
 * The Ask pane opens by itself, beside the page: for an empty artifact on this computer that no session owns, where
 * the person hands it to an agent and then follows what the agent does in the pane. Not once the artifact is written:
 * an editor needs the width (at a laptop's, a deck loses its slide list and a doc its comments beside the text), and
 * the person opens the pane when they have something to say. Not where the pane would cover the page (a narrow view),
 * not where there is no bar, and not once the person closed it (`closed`: {@link ASK_CLOSED_KEY}).
 */
export function askOpensByItself(
  boot: Pick<ShellBoot, 'empty' | 'owner' | 'cloud' | 'typeServer'>,
  at: { width: number; barHidden: boolean; closed: boolean },
): boolean {
  if (!boot.empty || boot.owner || boot.cloud || boot.typeServer) return false;
  return !at.barHidden && !at.closed && at.width >= ASK_BESIDE_MIN;
}

/** Where the Shell keeps that the person closed the Ask pane that opened by itself (`localStorage`, `'1'`). */
export const ASK_CLOSED_KEY = 'open-artifacts-ask-closed';

/** The owner session as the library reports it. */
export type Owner = NonNullable<ArtifactView['owner']>;

/** The host that embeds the Shell, once it said `host_hello`. */
export interface HostInfo {
  /** The host's origin: host messages go only there (`view`: the daemon's view channel). */
  origin: string;
  caps: HostCaps;
  /** What the host calls its agent, when it said. */
  agentName: string | null;
  /**
   * A connected adapter declared this origin (`caps.open.origins`), or the host is the adapter's own top-level view:
   * it gets prompts, comment text, links and saved files. An undeclared host (no adapter declared any origin) gets
   * what it got before, with no prompt or comment text.
   */
  declared: boolean;
  /** How host messages travel: to the parent frame, or through the daemon to the adapter that opened the view. */
  via: 'frame' | 'view';
  /** The host's colour scheme, when it gave one. */
  theme: HostTheme | null;
  /** Where the host can send an export (a declared host's only, at most `MAX_HOST_DESTINATIONS`). */
  destinations: HostDestination[];
}

/**
 * Whether a `host_hello` from `origin` is taken: `declared` when a connected adapter declared the origin, `refused`
 * when adapters declared others, `undeclared` when none declared any (or the list could not be read: `null`).
 */
export function hostVerdict(origin: string, hosts: readonly string[] | null): 'declared' | 'undeclared' | 'refused' {
  if (!hosts || !hosts.length) return 'undeclared';
  return hosts.includes(origin) ? 'declared' : 'refused';
}

/** The host a `host_hello` makes, reduced to its fields; `null` for anything else. */
export function hostOf(message: unknown, origin: string, declared: boolean, via: HostInfo['via'] = 'frame'): HostInfo | null {
  const hello = hostToShellOf(message);
  if (!hello || hello.openArtifacts !== 'host_hello') return null;
  return {
    origin,
    caps: hello.caps,
    agentName: hello.agentName ?? null,
    declared,
    via,
    theme: hello.theme ?? null,
    destinations: declared ? (hello.destinations ?? []) : [],
  };
}

/**
 * What a Shell message to `host` carries: an undeclared host gets no prompt or comment text, and neither links nor
 * saved files (`null`: not sent).
 */
export function toHostMessage(host: HostInfo, message: ShellToHost): ShellToHost | null {
  if (host.declared) return message;
  switch (message.openArtifacts) {
    case 'new_session':
      return { ...message, prompt: '' };
    case 'comment_summon':
      return { ...message, text: '' };
    case 'open_external':
    case 'saved_file':
    // What a page does with a model is for a host the person set up, not any page that frames the Shell.
    case 'model_use':
    case 'model_notice':
      return null;
    default:
      return message;
  }
}

/**
 * Whether the title menu offers "Switch artifact" (and its "All artifacts"): not when the host has its own way between
 * artifacts (`caps.switcher`), where navigating would take its view away from the artifact it opened.
 */
export function offersSwitch(host: Pick<HostInfo, 'caps'> | null): boolean {
  return host?.caps.switcher !== true;
}

/**
 * The `saved` message for the host: the page's save state (`null` before it reported one, or while a page loads) and
 * whether leaving now loses work. Every host gets it, declared or not: it carries nothing the person typed.
 */
export function savedMessage(report: Pick<ChromeReport, 'saved' | 'leaveLosesWork'>): Extract<ShellToHost, { openArtifacts: 'saved' }> {
  return { openArtifacts: 'saved', state: report.saved ?? null, leaveLosesWork: report.leaveLosesWork === true };
}

/** The page request a destination's pick sends the agent (data: the host's label and id, quoted). */
export function destinationRequest(destination: HostDestination, artifactTitle: string): string {
  return `Export "${artifactTitle}" and send it to the destination the person picked in the Export tab: "${destination.label}" (destination id: ${destination.id}). The host app that embeds the Shell offered this destination.`;
}

/** A goto or host_hello for the Shell; the parsed form of a host's message. */
export type HostMessage = HostToShell;

/** Share roles, most rights first. */
export const ROLES: readonly ShareRole[] = ['editor', 'commenter', 'viewer'];

/** The agent's display name: the host's, else the boot's, else a generic one. */
export function agentNameOf(host: HostInfo | null, boot: Pick<ShellBoot, 'agentName'> | null, fallback: string): string {
  return host?.agentName || boot?.agentName || fallback;
}

/**
 * The agent is at work: the owner session runs a turn that works on this artifact (`working`; a daemon that does not
 * say counts every turn); with no owner known, the page says its agent is busy. The page's word is the daemon's
 * presence as its type server last passed it on, so it can be stale (a type server stopped mid-turn never says idle);
 * the owner, which the Shell refreshes on every harness change, decides when there is one.
 */
export function isWorking(owner: Owner | null | undefined, report: ChromeReport): boolean {
  if (owner) return owner.working === true || (owner.live && owner.status === 'running' && owner.working !== false);
  return !!report.agent?.busy;
}

/** What the owner status chip says. */
export type OwnerState = 'none' | 'working' | 'idle' | 'offline';

/** The owner status chip's state. */
export function ownerState(owner: Owner | null | undefined, report: ChromeReport): OwnerState {
  if (isWorking(owner, report)) return 'working';
  if (!owner) return 'none';
  return owner.live || owner.wakes ? 'idle' : 'offline';
}

/** The host can show the owner session: it offers sessions and a session owns the artifact. */
export function canOpenSession(host: HostInfo | null, owner: Owner | null | undefined): boolean {
  return !!(host?.caps.sessions && owner?.session);
}

/** The comments button shows when the page has comments and no button of its own. */
export function showsComments(report: ChromeReport): boolean {
  return !!(report.comments?.available && !report.comments.pageButton);
}

/**
 * What the comments button does. It shows and hides the comments list for a viewer, and on a page whose button does
 * only that (`listOnly`); otherwise it turns comment mode on and off. `menu`: the caret beside it, with the list and
 * Comment on selection.
 */
export function commentsButtonOf(comments: NonNullable<ChromeReport['comments']>, viewer: boolean): { pressed: boolean; press: ChromeCommand; menu: boolean } {
  if (comments.listOnly) return { pressed: comments.open, press: { cmd: 'comments_list', open: !comments.open }, menu: false };
  if (viewer) return { pressed: comments.open, press: { cmd: 'comments_list', open: !comments.open }, menu: true };
  return { pressed: comments.on, press: { cmd: 'comments_mode', on: !comments.on }, menu: true };
}

/** The count badge: empty for none, `99+` past 99. */
export function countText(count: number | undefined): string {
  if (!count || count < 0) return '';
  return count > 99 ? '99+' : String(count);
}

/** When an artifact last changed, for sorting. */
export function changedAt(a: Pick<ArtifactView, 'openedAt' | 'contentAt' | 'updatedAt' | 'createdAt'>): number {
  return Date.parse(a.openedAt || a.contentAt || a.updatedAt || a.createdAt || '') || 0;
}

/**
 * Switch artifact's list: the owner session's artifacts when it has more
 * than one, else every artifact; the most recent first.
 */
export function switchPool(library: ArtifactView[], owner: Owner | null | undefined): { inSession: boolean; list: ArtifactView[] } {
  const bySession = owner?.session
    ? library.filter((a) => a.owner && a.owner.harness === owner.harness && a.owner.session === owner.session)
    : [];
  const inSession = bySession.length > 1;
  const pool = inSession ? bySession : library;
  return { inSession, list: [...pool].sort((a, b) => changedAt(b) - changedAt(a)) };
}

/** A readable Design link to a page, an artboard or a running artboard; the editor resolves the name. */
const DESIGN_PLACE_FRAGMENT = /^#(?:page|artboard|play)-[^=&]+$/;

/** The shareable page of a Design canvas. Keep only its page id from the fragment. */
export function designPageFragment(fragment: string): string {
  const page = new URLSearchParams(fragment.replace(/^#/, '')).get('page');
  return page ? '#' + new URLSearchParams({ page }).toString() : '';
}

/** The page parameter is shared with Design. Old Sheet links used #sheet- followed by the sheet ID. */
export function sheetPageFragment(fragment: string): string {
  if (fragment.startsWith('#sheet-') && !fragment.includes('=')) {
    const id = fragment.slice('#sheet-'.length);
    return id ? '#' + new URLSearchParams({ page: id }).toString() : '';
  }
  return designPageFragment(fragment);
}

/** The types with a read-only view for another page to frame at {@link INLINE_VIEW_FRAGMENT}. */
const INLINE_VIEW_TYPES: ReadonlySet<string> = new Set(['slides', 'data']);

/**
 * A deck or a dashboard framed by another page at {@link INLINE_VIEW_FRAGMENT}: no bar, and the page shows the
 * read-only view.
 */
export function inlineView(boot: Pick<ShellBoot, 'type'>, shellHref: string, embedded: boolean): boolean {
  return embedded && INLINE_VIEW_TYPES.has(boot.type) && new URL(shellHref).hash === INLINE_VIEW_FRAGMENT;
}

/**
 * The page's address in the frame: the boot's page with `open_artifacts_shell`, `open_artifacts_id`
 * and the `comment` thread taken from the Shell's own address. `null` when
 * there is no page.
 */
export function pageAddress(boot: Pick<ShellBoot, 'page' | 'id'> & Partial<Pick<ShellBoot, 'type' | 'typeServer'>>, shellHref: string, embedded = false): string | null {
  if (!boot.page) return null;
  const shell = new URL(shellHref);
  const thread = shell.searchParams.get(SHELL_PARAMS.comment);
  try {
    const at = new URL(boot.page, shell.href);
    at.searchParams.set(SHELL_PARAMS.shell, shell.origin);
    at.searchParams.set(SHELL_PARAMS.id, boot.id);
    // Under their names before the rename too: a type server's page on an older SDK or runtime finds its Shell by them.
    at.searchParams.set(LEGACY_SHELL_PARAMS.shell, shell.origin);
    at.searchParams.set(LEGACY_SHELL_PARAMS.id, boot.id);
    if (boot.type === 'slides' && SLIDE_FRAGMENT.test(shell.hash)) at.hash = shell.hash;
    if (boot.type !== undefined && inlineView({ type: boot.type }, shell.href, embedded)) at.hash = shell.hash;
    if (boot.type === 'docs') {
      at.searchParams.set('doc_link_base', boot.typeServer?.invite || shell.origin + shell.pathname);
      const tab = shell.searchParams.get('tab');
      if (tab) at.searchParams.set('tab', tab);
      at.hash = shell.hash;
    }
    if (boot.type === 'sheets') at.hash = sheetPageFragment(shell.hash);
    if (boot.type === 'whiteboard' && ELEMENT_FRAGMENT.test(shell.hash)) at.hash = shell.hash;
    if (boot.type === 'design') {
      const hash = (DESIGN_PLACE_FRAGMENT.test(shell.hash) || ELEMENT_FRAGMENT.test(shell.hash)) ? shell.hash : designPageFragment(shell.hash);
      if (hash) at.hash = hash;
    }
    if (boot.type === 'design' || boot.type === 'slides') {
      if (shell.searchParams.get('open_artifacts_engine') === 'off') at.searchParams.set('open_artifacts_engine', 'off');
      if (shell.searchParams.get('open_artifacts_live') === 'all') at.searchParams.set('open_artifacts_live', 'all');
    }
    if (thread) at.searchParams.set(SHELL_PARAMS.comment, thread);
    return at.href;
  } catch {
    return boot.page;
  }
}

/** The Shell's address without the parameter `name`, or `null` when it has none. */
export function addressWithout(shellHref: string, name: string): string | null {
  const url = new URL(shellHref);
  if (!url.searchParams.has(name)) return null;
  url.searchParams.delete(name);
  return `${url.pathname}${url.search}${url.hash}`;
}

/** The Shell's address without the `comment` thread (it is the page's to read), or `null` when unchanged. */
export function addressWithoutThread(shellHref: string): string | null {
  return addressWithout(shellHref, SHELL_PARAMS.comment);
}

/** The panel the Shell's address asks to open on load (`?panel=share` or `?panel=export`), or `null`. */
export function panelOf(shellHref: string): 'share' | 'export' | null {
  const value = new URL(shellHref).searchParams.get(SHELL_PARAMS.panel);
  return value === 'share' || value === 'export' ? value : null;
}

/** The page's own origin: chrome messages go only there and come only from there. */
export function pageOriginOf(page: string | null, shellHref: string): string {
  try {
    return page ? new URL(page, shellHref).origin : new URL(shellHref).origin;
  } catch {
    return new URL(shellHref).origin;
  }
}

/**
 * The Share button shows "shared": from the share state when loaded (on a cloud host: anyone named, or access past
 * them), else the page or the library.
 */
export function isShared(view: ShareView | null, report: ChromeReport, artifact: Pick<ArtifactView, 'shared'> | null): boolean {
  if (view?.cloud) return isCloudShared(view.cloud);
  return view ? view.lan : !!(report.shareOn || artifact?.shared);
}

/** The people who joined, online first, then the most recently seen. */
export function sortedGuests(view: ShareView): ShareGuest[] {
  return [...(view.guests ?? [])].sort((a, b) => Number(b.online) - Number(a.online) || (b.seen ?? b.joined).localeCompare(a.seen ?? a.joined));
}

/** The network addresses the panel names, with the port; the Tailscale address has a line of its own. */
export function shownAddresses(view: ShareView): string[] {
  const all = view.addresses ?? [];
  const lan = all.filter((a) => a !== view.tailnet?.address);
  const port = view.port ? `:${view.port}` : '';
  return (lan.length ? lan : all).map((a) => `${a.includes(':') ? `[${a}]` : a}${port}`);
}

/** The link that gives away the least among those that are on, or `null`. */
export function leastRole(view: ShareView): ShareRole | null {
  return [...ROLES].reverse().find((role) => view.links[role]?.on) ?? null;
}

/**
 * The link to give someone else, as the Export tab's Copy link and the title menu's give it: a cloud host's own
 * address, or the invite link of the least role that is on (at the network address, not 127.0.0.1). `null` when every
 * link is off: then only the Shell's own address is left.
 */
export function givenLink(view: ShareView): { which: string; url: string } | null {
  if (view.cloud) return view.cloud.url ? { which: 'cloud', url: view.cloud.url } : null;
  const role = leastRole(view);
  const url = role ? view.links[role]?.url : undefined;
  return role && url ? { which: role, url } : null;
}

/** How a message reached the owner session, from `artifacts.ask`'s `via`. */
export type Delivery = 'delivered' | 'drafted' | 'inbox' | 'failed';

/** The {@link Delivery} of an `artifacts.ask` answer. */
export function deliveryOf(via: string | undefined, status?: string): Delivery {
  // The harness put it in the conversation for the person to send there: delivered, but not yet to the agent.
  if (via === 'live' && status === 'drafted') return 'drafted';
  // `events`: an MCP client of the session had an event stream open, which took it at once.
  if (via === 'live' || via === 'wait' || via === 'events') return 'delivered';
  // A cloud host whose owner's computer is connected: it has it now.
  if (via === 'link' && status === 'delivered') return 'delivered';
  // `link`: a cloud host keeps it until the owner's computer connects; like the inbox, the agent sees it later.
  if (via === 'inbox' || via === 'link') return 'inbox';
  return 'failed';
}

/** One message the person sent from the Shell (kept in session storage, and hydrated from the daemon's request ledger). */
export interface SentMessage {
  text: string;
  /** ISO time. */
  at: string;
  delivery: Delivery;
  /** The request's id, when the host follows requests: where it stands is read by it ({@link sentAfterRequests}). */
  id?: string;
  /** Terminal state once the session's turn ended (`done`) or the session went away (`stopped`). */
  settled?: 'done' | 'stopped';
  /** The agent's reply to this request, once answered. */
  reply?: string;
  /** ISO time when the agent replied. */
  repliedAt?: string;
}

/**
 * Appends a sent message, keeping the last `limit`. One whose request the list already holds is not added again: the
 * host says where a request stands (`request/state`, with what was sent) as soon as it waits, before the send's answer,
 * which comes after the wake merge window. The list keeps what the host said; the same list comes back.
 */
export function appendSent(list: SentMessage[], message: SentMessage, limit = 50): SentMessage[] {
  if (message.id !== undefined && list.some((m) => m.id === message.id)) return list;
  return [...list, message].slice(-limit);
}

/**
 * The owner session took what waited in its inbox (`wake/state` with `via: "taken"`): this tab's waiting messages are
 * delivered now. Only for messages the host does not follow by id (an older host): one with an id is told where it
 * stands itself ({@link sentAfterRequests}), and a session taking something else does not move it. The same list when
 * nothing changes.
 */
export function takenSent(list: SentMessage[]): SentMessage[] {
  if (!list.some((m) => m.delivery === 'inbox' && m.id === undefined)) return list;
  return list.map((m) => (m.delivery === 'inbox' && m.id === undefined ? { ...m, delivery: 'delivered' as const } : m));
}

/** How the Ask pane shows a request in `state`: it waits, the agent has it, it is in the conversation, or it failed. */
export function deliveryOfState(state: RequestState): Delivery {
  if (state === 'waiting') return 'inbox';
  if (state === 'drafted') return 'drafted';
  return state === 'failed' ? 'failed' : 'delivered';
}

const settledOfState = (state: RequestState): SentMessage['settled'] =>
  state === 'done' ? 'done' : state === 'stopped' ? 'stopped' : undefined;

/**
 * This tab's sent messages after the host said where requests stand (`request/state`, one at a time, or the artifact's
 * `requests`): each message the host names, by its id, is shown as the host says (with any agent `reply`), and Ask-pane
 * requests the daemon kept (`text` set) that this tab does not yet hold are restored. One it does not name keeps what
 * it had. The same list when nothing changes.
 */
export function sentAfterRequests(
  list: SentMessage[],
  requests: ReadonlyArray<Pick<ArtifactRequest, 'id' | 'state'> & Partial<Pick<ArtifactRequest, 'kind' | 'at' | 'text' | 'reply' | 'repliedAt'>>>,
  limit = 50,
): SentMessage[] {
  if (!requests.length) return list;
  const byId = new Map(requests.map((r) => [r.id, r]));
  const haveIds = new Set<string>();
  let changed = false;
  const updated = list.map((m) => {
    if (m.id !== undefined) haveIds.add(m.id);
    const r = m.id !== undefined ? byId.get(m.id) : undefined;
    if (!r) return m;
    const delivery = deliveryOfState(r.state);
    const settled = settledOfState(r.state);
    const reply = typeof r.reply === 'string' && r.reply ? r.reply : m.reply;
    const repliedAt = typeof r.repliedAt === 'string' && r.repliedAt ? r.repliedAt : m.repliedAt;
    if (delivery === m.delivery && settled === m.settled && reply === m.reply && repliedAt === m.repliedAt) return m;
    changed = true;
    const next: SentMessage = {
      text: m.text,
      at: m.at,
      delivery,
      id: m.id!,
      ...(settled ? { settled } : {}),
      ...(reply ? { reply } : {}),
      ...(repliedAt ? { repliedAt } : {}),
    };
    return next;
  });
  const added: SentMessage[] = [];
  for (const r of requests) {
    if (haveIds.has(r.id) || (r.kind && r.kind !== 'request') || typeof r.text !== 'string' || !r.text) continue;
    haveIds.add(r.id);
    const settled = settledOfState(r.state);
    const reply = typeof r.reply === 'string' && r.reply ? r.reply : undefined;
    const repliedAt = typeof r.repliedAt === 'string' && r.repliedAt ? r.repliedAt : undefined;
    added.push({
      text: r.text,
      at: typeof r.at === 'string' && r.at ? r.at : new Date().toISOString(),
      delivery: deliveryOfState(r.state),
      id: r.id,
      ...(settled ? { settled } : {}),
      ...(reply ? { reply } : {}),
      ...(repliedAt ? { repliedAt } : {}),
    });
  }
  if (!changed && !added.length) return list;
  if (!added.length) return updated;
  return [...updated, ...added].sort((a, b) => a.at.localeCompare(b.at)).slice(-limit);
}

/** Parses stored sent messages, dropping anything malformed. */
export function parseSent(raw: string | null): SentMessage[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.filter(
      (m): m is SentMessage =>
        !!m && typeof m === 'object' && typeof (m as SentMessage).text === 'string' && typeof (m as SentMessage).at === 'string',
    ).map((m) => ({
      text: m.text,
      at: m.at,
      delivery: m.delivery === 'inbox' || m.delivery === 'failed' || m.delivery === 'drafted' ? m.delivery : 'delivered',
      ...(typeof m.id === 'string' && m.id ? { id: m.id } : {}),
      ...(m.settled === 'done' || m.settled === 'stopped' ? { settled: m.settled } : {}),
      ...(typeof m.reply === 'string' && m.reply ? { reply: m.reply } : {}),
      ...(typeof m.repliedAt === 'string' && m.repliedAt ? { repliedAt: m.repliedAt } : {}),
    }));
  } catch {
    return [];
  }
}

// ---- the boot and the page's frame ---------------------------------------------------------------------------------

/**
 * The finished boot `artifacts.boot` answered for the pending boot `pending`: the same artifact, not pending. Throws
 * when the answer is not one.
 */
export function finishedBoot(value: unknown, pending: Pick<ShellBoot, 'id'>): ShellBoot {
  const boot = value as Partial<ShellBoot> | null;
  if (!boot || typeof boot !== 'object' || boot.id !== pending.id || typeof boot.title !== 'string' || typeof boot.type !== 'string') {
    throw new Error(`No boot for ${pending.id}.`);
  }
  const { pending: _pending, ...rest } = boot as ShellBoot;
  return rest;
}

/** The boot while its page is being opened (again): what the bar needs stays, the page goes. */
export function pendingBoot(boot: ShellBoot): ShellBoot {
  return { ...boot, page: null, pageUrl: null, pageKind: null, problem: null, pending: true };
}

/** The boot that shows `problem` instead of the page. */
export function problemBoot(boot: ShellBoot, problem: string): ShellBoot {
  const { pending: _pending, ...rest } = boot;
  return { ...rest, page: null, pageUrl: null, pageKind: null, problem };
}

/**
 * Why a page server refused the frame (`frame_denied`), or `null` when the message is not one. An unknown reason
 * reads as `not_open`: the address is asked for again either way.
 */
export function frameDeniedReason(message: unknown): FrameDeniedReason | null {
  // A type server on an older SDK sends the envelope under `openArtifact` only.
  const m = adoptLegacyEnvelope(message) as { openArtifacts?: unknown; reason?: unknown } | null;
  if (!m || typeof m !== 'object' || m.openArtifacts !== 'frame_denied') return null;
  return (FRAME_DENIED_REASONS as readonly unknown[]).includes(m.reason) ? (m.reason as FrameDeniedReason) : 'not_open';
}

/** What a `frame_denied` does: ask for the page's address again (once), or show the problem. */
export function afterFrameDenied(boot: Pick<ShellBoot, 'typeServer'>, retried: boolean): 'reopen' | 'problem' {
  // A type server's own Shell has no Library API to ask: its page is the one it served.
  return retried || boot.typeServer ? 'problem' : 'reopen';
}

/**
 * The frame's page shows once it says so (its first `chrome_report`). A page that is not a type server's may never
 * speak the chrome protocol: it shows on `load`.
 */
export function readyOnLoad(pageKind: ShellBoot['pageKind']): boolean {
  return pageKind !== 'server';
}

/** The longest the cover stays after the frame's `load` when its page has not said it is ready. */
export const FRAME_READY_FALLBACK_MS = 1_500;
/** How long a new page frame may go without `load` or a report, counting only time the tab is visible. */
export const FRAME_LOAD_TIMEOUT_MS = 30_000;
/** How long the cover takes to fade. */
export const COVER_FADE_MS = 150;

/**
 * A boot for development, when the daemon did not inject one: built from
 * `artifacts.open` and `artifact` answers.
 */
export function devBoot(
  detail: ArtifactView,
  page: { page: string; page_url: string } | null,
  problem: string | null,
): ShellBoot {
  return {
    id: detail.id,
    url: detail.url,
    title: detail.title,
    type: detail.type,
    typeTitle: detail.typeTitle,
    root: detail.root,
    page: page?.page ?? null,
    pageUrl: page?.page_url ?? null,
    pageKind: null,
    problem: page ? null : problem,
    empty: false,
    prompt: null,
    owner: detail.owner ? { harness: detail.owner.harness, key: null } : null,
    agentName: '',
    userName: '',
    version: 'dev',
  };
}

// ---- the page's report (chrome protocol) --------------------------------------------------------------------------

const SAVED: readonly ChromeSaved[] = ['saved', 'saving', 'unsaved', 'reconnecting', 'readonly'];
const WHY: readonly ChromeWhy[] = ['older_version', 'agent_working', 'draft_open', 'comments_on', 'needs_agent', 'unsaved', 'other'];
const ACTION_ID = /^[a-z][a-z0-9_-]{0,31}$/;
/** Formats a page may list, and variants per format (Design's PNG has nine). */
export const MAX_FORMATS = 8;
export const MAX_VARIANTS = 16;
const FORMAT = /^[a-z0-9]{1,8}$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A short display string from the page: trimmed, no control characters, at most `max` characters. */
function shortText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  // eslint-disable-next-line no-control-regex
  const text = [...value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()].slice(0, max).join('');
  return text || undefined;
}

function whyOf(value: unknown): ChromeWhy | undefined {
  return WHY.includes(value as ChromeWhy) ? (value as ChromeWhy) : undefined;
}

/**
 * The page's report as the Shell keeps it. The v1 parts pass as they are;
 * the newer ones are checked one entry at a time (a bad entry is dropped,
 * not the report), and lists are capped.
 */
export function normalizeReport(raw: unknown): ChromeReport {
  if (!isRecord(raw)) return {};
  const out: ChromeReport = {};
  if (typeof raw.title === 'string') out.title = raw.title.trim().slice(0, 256);
  for (const key of ['comments', 'agent'] as const) if (isRecord(raw[key])) (out as Record<string, unknown>)[key] = raw[key];
  for (const key of ['ready', 'history', 'share', 'shareOn', 'exports', 'leaveLosesWork', 'hasContent'] as const) {
    if (typeof raw[key] === 'boolean') out[key] = raw[key];
  }
  if (SAVED.includes(raw.saved as ChromeSaved)) out.saved = raw.saved as ChromeSaved;
  if (Array.isArray(raw.actions)) {
    const seen = new Set<string>();
    const actions: ChromeAction[] = [];
    for (const entry of raw.actions) {
      if (!isRecord(entry) || typeof entry.id !== 'string' || !ACTION_ID.test(entry.id) || seen.has(entry.id)) continue;
      seen.add(entry.id);
      const label = shortText(entry.label, 48);
      const why = whyOf(entry.why);
      actions.push({ id: entry.id, ...(label ? { label } : {}), ...(entry.disabled === true ? { disabled: true } : {}), ...(why ? { why } : {}) });
      if (actions.length === 18) break;
    }
    out.actions = actions;
  }
  if (Array.isArray(raw.formats)) {
    const seen = new Set<string>();
    const formats: ChromeFormat[] = [];
    for (const entry of raw.formats) {
      if (!isRecord(entry) || typeof entry.format !== 'string' || !FORMAT.test(entry.format) || seen.has(entry.format)) continue;
      seen.add(entry.format);
      const label = shortText(entry.label, 48);
      const description = shortText(entry.description, 160);
      const why = whyOf(entry.why);
      const reason = shortText(entry.disabledReason, 160);
      const variants = Array.isArray(entry.variants)
        ? entry.variants
            .filter((v): v is Record<string, unknown> => isRecord(v) && typeof v.id === 'string' && ACTION_ID.test(v.id))
            .slice(0, MAX_VARIANTS)
            .map((v) => {
              const vLabel = shortText(v.label, 80);
              const vDescription = shortText(v.description, 160);
              const vReason = shortText(v.disabledReason, 160);
              return {
                id: v.id as string,
                ...(vLabel ? { label: vLabel } : {}),
                ...(vDescription ? { description: vDescription } : {}),
                ...(v.disabled === true ? { disabled: true } : {}),
                ...(vReason ? { disabledReason: vReason } : {}),
              };
            })
        : undefined;
      formats.push({
        format: entry.format,
        ...(label ? { label } : {}),
        ...(description ? { description } : {}),
        ...(entry.disabled === true ? { disabled: true } : {}),
        ...(why ? { why } : {}),
        ...(reason ? { disabledReason: reason } : {}),
        ...(entry.interactive === true ? { interactive: true } : {}),
        ...(entry.more === true ? { more: true } : {}),
        ...(variants?.length ? { variants } : {}),
      });
      if (formats.length === MAX_FORMATS) break;
    }
    out.formats = formats;
  }
  if (isRecord(raw.shareNotice) && raw.shareNotice.tone === 'warning' && typeof raw.shareNotice.text === 'string' && raw.shareNotice.text.trim()) {
    out.shareNotice = { text: raw.shareNotice.text.slice(0, 2000), tone: 'warning' };
  }
  if (Array.isArray(raw.peers)) out.peers = peersOf(raw.peers);
  if (isRecord(raw.dev) && typeof raw.dev.open === 'boolean') {
    out.dev = { open: raw.dev.open };
    if (typeof raw.dev.window === 'string' && /^dev-\w{20}$/.test(raw.dev.window)) out.dev.window = raw.dev.window;
    const waiting = raw.dev.waiting;
    if (typeof waiting === 'number' && Number.isSafeInteger(waiting) && waiting > 0) out.dev.waiting = waiting;
  }
  if (raw.following === null) out.following = null;
  else if (typeof raw.following === 'string' && CHROME_PEER_KEY.test(raw.following)) out.following = raw.following;
  return out;
}

/** The peers of a report: valid keys, once each, at most {@link MAX_CHROME_PEERS}. */
function peersOf(raw: unknown[]): ChromePeer[] {
  const seen = new Set<string>();
  const peers: ChromePeer[] = [];
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.key !== 'string' || !CHROME_PEER_KEY.test(entry.key) || seen.has(entry.key)) continue;
    const name = shortText(entry.name, 80);
    if (!name) continue;
    seen.add(entry.key);
    peers.push({
      key: entry.key,
      name,
      ...(typeof entry.color === 'string' && COLOR.test(entry.color) ? { color: entry.color.toLowerCase() } : {}),
      ...(entry.self === true ? { self: true } : {}),
      ...(entry.followsYou === true ? { followsYou: true } : {}),
    });
    if (peers.length === MAX_CHROME_PEERS) break;
  }
  return peers;
}

/** The page offers following someone's view. */
export function offersFollow(report: ChromeReport): boolean {
  return report.following !== undefined;
}

/** The peer this view follows, while they are still listed. */
export function followedPeer(report: ChromeReport): ChromePeer | null {
  const key = report.following;
  return key ? (report.peers?.find((peer) => peer.key === key) ?? null) : null;
}

/** Peer colours, as the pages pick them (editor-kit's palette), for a peer the page gave none. */
export const PEER_COLORS = ['#dc3c3d', '#019c7f', '#fbb315', '#ce447d', '#10a122', '#257de0', '#d25f25', '#785ee8'];

/** A peer's colour: theirs, else one picked from their key. */
export function peerColorOf(peer: Pick<ChromePeer, 'key' | 'color'>): string {
  if (peer.color) return peer.color;
  let hash = 0;
  for (const char of peer.key) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return PEER_COLORS[hash % PEER_COLORS.length]!;
}

/** Text colour that reads on a peer colour. */
export function inkOnColor(hex: string): '#0b0b0b' | '#ffffff' {
  const channel = (at: number) => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  return luminance > 0.4 ? '#0b0b0b' : '#ffffff';
}

/** Initials for a peer's avatar: the first letters of the first two words. */
/** The viewer's own name, or '' while the server only has the stand-in it gives a viewer it can't name. */
export function ownName(userName: string): string {
  const name = userName.trim();
  return name.toLowerCase() === 'you' ? '' : name;
}

export function peerInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.slice(0, 2).map((word) => [...word][0] ?? '');
  return (letters.join('') || '?').toUpperCase();
}

/** The page offers exports: detailed formats, or v1 items. */
export function hasExports(report: ChromeReport): boolean {
  return !!(report.formats?.length || report.exports);
}

/**
 * The Export tab offers the whole folder as a zip, last: on any page but a
 * read-only one (an older version's page, which the folder no longer is).
 */
export function offersArchive(report: ChromeReport): boolean {
  return report.saved !== 'readonly';
}

/** The Share panel has an Export tab: the page's exports, or the folder's zip. */
export function hasExportTab(report: ChromeReport): boolean {
  return hasExports(report) || offersArchive(report);
}

/** The page's action with this id, when declared. */
export function actionOf(report: ChromeReport, id: string): ChromeAction | undefined {
  return report.actions?.find((action) => action.id === id);
}

/** Actions the Shell's own controls stand for, never listed as page actions. */
const DRAWN_ELSEWHERE = new Set(['chat_toggle']);

/** The actions the artifact menu lists. */
export function menuActions(report: ChromeReport): ChromeAction[] {
  return (report.actions ?? []).filter((action) => !DRAWN_ELSEWHERE.has(action.id));
}

/**
 * How long a page must keep saving before the bar says "Saving…", ms. Pages report `saving` for every edit (it covers
 * the write debounce too), so a quick save never shows.
 */
export const SAVING_SHOWN_AFTER_MS = 500;

/** What the save indicator shows. */
export type SaveIndicator = 'none' | 'saving' | 'reconnecting' | 'unsaved' | 'retry' | 'readonly';

/**
 * The save indicator: Read-only always; Saving…
 * and Reconnecting… only for pages that declare `save_now` (others save
 * too often for it to be worth a flicker); a failed save always, as a
 * retry button when `save_now` can run.
 */
export function saveIndicator(report: ChromeReport): SaveIndicator {
  const save = actionOf(report, 'save_now');
  switch (report.saved) {
    case 'readonly':
      return 'readonly';
    case 'unsaved':
      return save && !save.disabled ? 'retry' : 'unsaved';
    case 'saving':
    case 'reconnecting':
      return save ? report.saved : 'none';
    default:
      return 'none';
  }
}

const FORMAT_NAMES: Record<string, string> = {
  pdf: 'PDF',
  // The browser's print dialog, offered for a page that declares no exports: most people save a PDF with it.
  print: 'PDF',
  pptx: 'PowerPoint',
  docx: 'Word',
  xlsx: 'Excel',
  png: 'PNG',
  jpg: 'JPEG',
  jpeg: 'JPEG',
  svg: 'SVG',
  gif: 'GIF',
  mp4: 'MP4',
  webm: 'WebM',
  html: 'HTML',
  md: 'Markdown',
  csv: 'CSV',
  json: 'JSON',
  zip: 'ZIP',
  txt: 'Text',
};

/** `all_slides` → `All slides`. */
export function humanize(id: string): string {
  const words = id.replace(/[_-]+/g, ' ').trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : id;
}

/** One row of the Export tab: a format, or one variant of it. */
export interface ExportEntry {
  key: string;
  label: string;
  /** The format's own name (for its icon). */
  kind: string;
  description?: string;
  format: string;
  variant?: string;
  interactive: boolean;
  /** The row opens something first: a chevron instead of the download arrow. */
  more: boolean;
  /** The row opens the browser's print dialog: no download arrow. */
  prints: boolean;
  disabled: boolean;
  why?: ChromeWhy;
  /** Why it is disabled, in the page's words (wins over `why`). */
  disabledReason?: string;
}

/** The Export tab's rows for the page's formats: one per format, or one per variant. */
export function exportEntries(report: ChromeReport): ExportEntry[] {
  const empty = report.hasContent === false;
  const out: ExportEntry[] = [];
  for (const f of report.formats ?? []) {
    const name = f.label ?? FORMAT_NAMES[f.format] ?? f.format.toUpperCase();
    const more = !!(f.more || f.interactive);
    const base = { kind: `${name} ${f.format}`, format: f.format, interactive: !!f.interactive, more, prints: f.format === 'print' && !more, ...(f.why ? { why: f.why } : {}) };
    if (f.variants?.length) {
      for (const v of f.variants) {
        const off = !!f.disabled || !!v.disabled;
        // The variant's own reason when it alone is off, else the format's.
        const reason = off ? ((v.disabled && v.disabledReason) || f.disabledReason) : undefined;
        // The variant's own line when it has one (pictures of slides are not editable slides), else the format's.
        const description = v.description ?? f.description;
        out.push({
          ...base,
          key: `${f.format}:${v.id}`,
          label: `${name} · ${v.label ?? humanize(v.id)}`,
          ...(description ? { description } : {}),
          variant: v.id,
          disabled: empty || off,
          ...(reason ? { disabledReason: reason } : {}),
        });
      }
    } else {
      out.push({ ...base, key: f.format, label: name, ...(f.description ? { description: f.description } : {}), disabled: empty || !!f.disabled, ...(f.disabled && f.disabledReason ? { disabledReason: f.disabledReason } : {}) });
    }
  }
  return out;
}

const REQUEST_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** A fresh export request id (matches `CHROME_REQUEST`). */
export function exportRequestId(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  const digits = REQUEST_ALPHABET.repeat(4);
  let id = '';
  for (let attempt = 0; id.length < 24; attempt++) {
    if (attempt >= 32) throw new Error('Unable to generate an export request ID.');
    for (const byte of random(24 - id.length)) {
      if (byte < digits.length) id += digits[byte];
      if (id.length === 24) break;
    }
  }
  return id;
}

/** How long Edit details waits for the page to say whether a new title was saved. */
export const RENAME_TIMEOUT_MS = 15_000;

/**
 * How a `rename` went that the page did not answer within {@link RENAME_TIMEOUT_MS} (it was reloading, or it saves
 * renames without answering): saved when the title the page reports by then is the new one, else not.
 */
export function unansweredRename(reported: string | undefined, title: string): ChromeRenameState {
  return reported !== undefined && reported.trim() === title.trim() ? 'done' : 'failed';
}

/** A page's `chrome_rename` state; anything it does not know counts as not saved. */
export function renameAnswer(state: unknown): ChromeRenameState {
  return state === 'done' || state === 'refused' ? state : 'failed';
}

// ---- page translation ----------------------------------------------------------------------------------------------

/** The base language of a tag (`pt-BR` → `pt`), lower-case; `''` for none. */
export const baseLanguage = (tag: string | null | undefined): string => (tag ?? '').toLowerCase().split('-')[0];

/** Most texts in one `translate_text`, and the longest text the Shell's translator takes. */
export const TRANSLATE_TEXTS_MAX = 32;
export const TRANSLATE_TEXT_MAX = 100_000;

/** A `translate_text`'s texts the Shell will translate: 1 to {@link TRANSLATE_TEXTS_MAX} strings, none too long. */
export function translatableTexts(texts: unknown): texts is string[] {
  return Array.isArray(texts) && texts.length >= 1 && texts.length <= TRANSLATE_TEXTS_MAX && texts.every((x) => typeof x === 'string' && x.length <= TRANSLATE_TEXT_MAX);
}

/** Texts done of all, as a whole percent from 0 to 100; `null` when the numbers do not say. */
export function progressPercent(progress: TranslateStatus['progress'] | null | undefined): number | null {
  if (!progress || !Number.isFinite(progress.done) || !Number.isFinite(progress.total) || progress.total <= 0) return null;
  return Math.round(Math.min(Math.max(progress.done / progress.total, 0), 1) * 100);
}

/** A language pack download's `progress` event as a percent; `null` when it does not say enough. */
export function downloadPercent({ loaded, total }: { loaded?: number; total?: number }): number | null {
  if (typeof loaded !== 'number' || !Number.isFinite(loaded) || loaded < 0) return null;
  if (typeof total === 'number' && Number.isFinite(total) && total > 1 && loaded <= total) return Math.round((loaded / total) * 100);
  return loaded <= 1 ? Math.round(loaded * 100) : null;
}

/** What the toast says when a translation fails with `error`. */
export function translateFailure(error: string): 'translateUnavailable' | 'translateTooLong' | 'translateFailed' {
  if (error === 'engine-unavailable') return 'translateUnavailable';
  if (error === 'engine-timeout') return 'translateTooLong';
  return 'translateFailed';
}

/** The Shell's translator could not be made for a reason that may pass (not a timeout, not a refusal). */
export const translatorNotReady = (error: string): boolean => error !== 'engine-timeout' && error !== 'NotAllowedError';

/** What the Shell knows of the page's translation. */
export interface TranslateView {
  /** The page's language, as it last said; `null` when it could not tell. */
  lang: string | null;
  /** The page has words it could translate into the viewer's language. */
  usable: boolean;
  phase: 'idle' | 'downloading' | 'translating' | 'translated';
  /** Texts done of all, while translating. */
  progress: { done: number; total: number } | null;
  /** Percent of the language pack, while downloading. */
  download: number | null;
  /** The last try failed as not ready yet: the button offers to try again. */
  retry: boolean;
}

export const TRANSLATE_START: TranslateView = { lang: null, usable: false, phase: 'idle', progress: null, download: null, retry: false };

/**
 * A probe's answer. Once the page said it can be translated (`settled`), later answers count only when nothing is
 * under way and the page now says it is in the viewer's language. Returns the new view and whether it is settled, or
 * `null` to leave things as they are.
 */
export function afterProbe(view: TranslateView, status: TranslateStatus, settled: boolean, viewer: string): { view: TranslateView; settled: boolean } | null {
  if (settled && (view.phase !== 'idle' || typeof status.lang !== 'string' || baseLanguage(status.lang) !== baseLanguage(viewer))) return null;
  const lang = typeof status.lang === 'string' || status.lang === null ? status.lang : view.lang;
  const usable = status.usable === true;
  const phase = view.phase === 'idle' && (status.state === 'translated' || status.state === 'translating') ? status.state : view.phase;
  return { view: { ...view, lang, usable, phase }, settled: usable && typeof status.lang === 'string' };
}

/** What the bar's translation button shows, or `null` for no button. */
export type TranslateButton =
  | { kind: 'busy'; key: 'translateDownloading' | 'translateWorking'; percent: number | null }
  | { kind: 'revert' }
  | { kind: 'translate'; retry: boolean };

/** The button for `view` and a viewer reading `viewer`: none unless the page is in another language it can leave. */
export function translateButton(view: TranslateView, viewer: string): TranslateButton | null {
  if (!view.usable || !view.lang || baseLanguage(view.lang) === baseLanguage(viewer)) return null;
  if (view.phase === 'downloading') return { kind: 'busy', key: 'translateDownloading', percent: view.download };
  if (view.phase === 'translating') return { kind: 'busy', key: 'translateWorking', percent: progressPercent(view.progress) };
  if (view.phase === 'translated') return { kind: 'revert' };
  return { kind: 'translate', retry: view.retry };
}
