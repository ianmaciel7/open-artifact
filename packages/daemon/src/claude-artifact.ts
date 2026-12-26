/**
 * A local copy of a design canvas, a slide deck, a design system or a page shared on claude.ai, from its link:
 * `open-artifacts import <link>`, the `artifacts.import` route's `{ url }` and `Artifact {action: "import"}`, the way a
 * copy link of a share is copied (`share-copy.ts`, `import-link.ts`).
 *
 * The link is an artifact page of claude.ai (`https://claude.ai/artifact/<id>`, or `…/code/artifact/<id>`), any query
 * or fragment ignored, or the artifact's content origin itself (`https://<uuid>.frame.claudeusercontent.com/…`). The
 * page names its content origin on its `<html>` (`data-frame-uuid`, `data-frame-uchost`); on that origin,
 * `/_f/current/` redirects to the live version's folder `/_f/<ver>/`, whose `_files.json` lists the version's files.
 * Anyone can read these for an artifact shared publicly; for one that is not, `/_f/current/` refuses (403).
 *
 * Claude's design canvases keep the files of Open Artifacts' design type (`project/canvas.json` and the `.dc.html`
 * artboards beside it), its slide decks those of the slides type (`project/deck.json`, `project/slides/<id>.html`, an
 * installed design system's copy in `project/ds/`), and its design systems those of the design-system type
 * (`project/design-system.json`, `README.md`, `tokens.json`, `components/`, `assets/`, …): {@link CLAUDE_COPIES}. Of
 * these only the `project/` files are copied (the rest is Claude's own editor).
 *
 * A page Claude made without a type becomes a page here ({@link CLAUDE_PAGE}). Such a page is one self-contained file:
 * its `_files.json` refuses (403) once `/_f/current/` has redirected, and `/_f/<ver>/` serves the document, with
 * claude.ai's runtime injected right after `<head>` between `<!-- frame-runtime -->` and `<!-- /frame-runtime -->`.
 * That block is left out ({@link withoutClaudeRuntime}) and the rest, as claude.ai serves it (a page written as a
 * fragment keeps the head claude.ai wraps it in), is the copy's `index.html`. An untyped artifact whose listing can be
 * read (an `index.html`, no `SKILL.md`, no `artifact-type/`) has its listed files copied at the copy's top; no such
 * artifact has been seen on claude.ai, so this is kept simple. A page's capabilities are declared on claude.ai, apart
 * from what its link serves, and its data stays there: a page that asks for capabilities gets a note saying so.
 *
 * Anything else is refused (`unsupported`), saying what it is. A Claude doc, a spreadsheet (Sheets), a whiteboard and a
 * dashboard are shared as Claude's own editor only (told apart by its `SKILL.md`: {@link claudeKindOf}), their
 * content staying on claude.ai's servers: each refusal says how to bring one over instead ({@link CLAUDE_HELD}).
 *
 * Every upload they name (`/_blob/<id>` in a text file, a `"blob": "<id>"` field in a JSON file, as a design system's
 * index names its asset and font uploads) is read from the content origin's `/_blob/<id>` and becomes an upload of the
 * copy (`_blobs/<id>.<ext>`, the extension from its media type; a page's `_blobs/<id>` with its media type in
 * `_blobs/<id>.json`, as the page type keeps an upload); an id that is not 32 hex digits gets one (the first
 * 32 of its bytes' sha256) and every reference to it is rewritten (in a JSON file, a `"blob"` or `"id"` field naming
 * it too, as a design system's `manifest.json` does). An upload the origin no longer has (404, 403, 410) is left out
 * and named in {@link ClaudeCopy.notes}; any other failure stops the copy before anything is written. The files, the
 * uploads and an `.artifact.json` naming the copy's type make an artifact archive in memory, which the caller imports
 * as it imports any archive (`artifact-import.ts`).
 *
 * Nothing is sent but the requests themselves: no token, no cookie, no redirect followed but `/_f/current/`'s to a
 * folder of the same origin. Only claude.ai and its content origins are read, over https; plain http only on this
 * computer's loopback (tests), where a page may name a loopback content origin.
 */

import { createHash } from 'node:crypto';
import {
  CLAUDE_FRAME_DOMAIN,
  CLAUDE_FRAME_UUID,
  MEDIA_TYPES,
  OpenArtifactsError,
  isLoopbackHostName,
  parseClaudeArtifactLink,
  titleInHtml,
  webSharePathProblem,
  WEB_SHARE_UPLOADS_AT_ONCE,
  type ClaudeArtifactLink,
} from '@openartifactsai/protocol';
import { zipBytes, type ArchiveEntry } from '@openartifactsai/server-sdk/zip';
import { bodyOf, deadline, fetchFailure, plain, SHARE_COPY_ANSWER_MS, SHARE_COPY_FILE_MS, SHARE_COPY_LIMITS, type Deadline, type ShareCopyLimits } from './share-copy.ts';
import { slugify } from './store.ts';

// The link's reading is the protocol's (claude-link.ts), which the home page runs too; these names stay for callers here.
export { CLAUDE_FRAME_DOMAIN, CLAUDE_SITE, parseClaudeArtifactLink, type ClaudeArtifactLink } from '@openartifactsai/protocol';

/** The kind of Claude artifact copied, told by its index file: the type of its copy, and how it is named. */
export interface ClaudeCopyKind {
  /** The file that only this kind of artifact has, which holds its title (under `project/`; a page's `index.html`). */
  index: string;
  /** The Open Artifacts type of the copy. */
  type: string;
  /** What it is, in a word or two (`canvas`), as the copy's errors and notes name it. */
  noun: string;
  /** The folder a copy without a title is named. */
  folder: string;
}

/**
 * The Claude artifacts whose `project/` is copied: a design canvas, a slide deck and a design system, by their index
 * files (the first an artifact has; a canvas's copy of a design system is under `project/ds/`, not at the top).
 */
export const CLAUDE_COPIES: readonly ClaudeCopyKind[] = [
  { index: 'project/canvas.json', type: 'design', noun: 'canvas', folder: 'claude-design' },
  { index: 'project/deck.json', type: 'slides', noun: 'deck', folder: 'claude-deck' },
  { index: 'project/design-system.json', type: 'design-system', noun: 'design system', folder: 'claude-design-system' },
];

/** A page Claude made without a type: its files are copied at the copy's top, as a page artifact's. */
export const CLAUDE_PAGE: ClaudeCopyKind = { index: 'index.html', type: 'page', noun: 'page', folder: 'claude-page' };

/** What to give instead of a link this is not. */
export const CLAUDE_LINK_FIX =
  'Give the link of a design canvas, a slide deck, a design system or a page shared on claude.ai: https://claude.ai/artifact/<id>, as its Share menu copies it.';

/** The name the Claude Docs viewer gives itself in its `SKILL.md`: an artifact made from it is a Claude doc. */
export const CLAUDE_DOCS_SKILL = 'pages';

/** How to bring a Claude doc over instead: export its tabs on claude.ai, import the files into a doc here. */
export const CLAUDE_DOC_FIX =
  'On claude.ai, open the doc and export each tab you want from its Export menu as Word (.docx) or Markdown (.md), then import each file into a doc here (Import file… in the doc\'s tabs menu, or the docs type\'s import action): each file becomes a tab.';

/** A Claude artifact shared as Claude's own editor only, its content staying on claude.ai's servers. */
export type ClaudeHeldKind = 'doc' | 'sheets' | 'whiteboard' | 'dashboard';

/** What each {@link ClaudeHeldKind} is and why it is not copied, in the words of its refusal, and how to bring it over instead. */
export const CLAUDE_HELD: Readonly<Record<ClaudeHeldKind, { what: string; fix: string }>> = {
  doc: { what: 'a Claude doc: its text stays in Claude Docs, and what claude.ai shares of it is only the viewer', fix: CLAUDE_DOC_FIX },
  sheets: {
    what: 'a Claude spreadsheet (Sheets): its cells stay in Claude Docs, and what claude.ai shares of it is only the editor',
    fix:
      'On claude.ai, open the spreadsheet and export it from its Export menu as Excel (.xlsx) or CSV, then bring it into a sheets artifact here: each CSV with Import CSV in the add-sheet menu (the list button at the bottom left), or dropped on the sheet, becomes a sheet, its formulas coming over as their values; an .xlsx file goes in with Import from Excel in the same menu, which asks an agent to bring it in.',
  },
  whiteboard: {
    what: "a Claude whiteboard: what is on it stays in claude.ai's live store, and what claude.ai shares of it is only the editor",
    fix: 'On claude.ai, open the whiteboard and download it as a PNG from its Export menu, then drop the picture on a whiteboard here; or ask an agent to redraw it here as a whiteboard.',
  },
  dashboard: {
    what: "a Claude dashboard: its layout and data stay on claude.ai, and its numbers are fetched with each viewer's own connectors",
    fix: 'Ask an agent to rebuild it here as a data dashboard from the same sources or files (on claude.ai, its Export menu saves a JSON file that lists its sources).',
  },
};

/** What the copy of a page that asks for capabilities says of them: how it differs from the page on claude.ai. */
export const CLAUDE_PAGE_CAPABILITIES_NOTE =
  'The page asks for capabilities (use() on window.claude), but what it declared on claude.ai and the data it stored there did not come over: until capabilities are declared here, use() gives it null. An agent declares the ones the page needs with Artifact {action: "publish", url, capabilities: {"db": true, …}} (a write may carry capabilities alone; the page type\'s guide lists them).';

/** A Claude design canvas, slide deck, design system or page downloaded and checked, ready to be imported. */
export interface ClaudeCopy {
  link: ClaudeArtifactLink;
  /** What was copied, and the type of the copy (`design`, `slides`, `design-system` or `page`). */
  kind: ClaudeCopyKind;
  /** The content origin and the version copied. */
  frame: string;
  version: string;
  /** The title its index gives (`project/canvas.json`, … `title`; a page's `<title>`), or `''`. */
  title: string;
  /** The artifact archive of the copy: one top folder named from the title, its files, its uploads and `.artifact.json`. */
  archive: Buffer;
  /** Files and uploads written, and their bytes. */
  files: number;
  bytes: number;
  /** What the copy leaves out, in a sentence each (an upload the content origin no longer has; a page's capabilities and data). */
  notes: string[];
}

/** Options of {@link fetchClaudeCopy}; tests make the limits and times smaller. */
export interface ClaudeCopyOptions {
  limits?: Partial<ShareCopyLimits>;
  answerMs?: number;
  fileMs?: number;
}

/** The largest artifact page read. */
const PAGE_MAX = 4 * 1024 * 1024;

/** The largest `_files.json` read. */
const LISTING_MAX = 8 * 1024 * 1024;

/** The largest `SKILL.md` read, to tell a Claude doc, spreadsheet, whiteboard or dashboard from another artifact made from a type. */
const SKILL_MAX = 256 * 1024;

const VERSION = /^[A-Za-z0-9._-]{1,128}$/;
const BLOB_ID = /^[A-Za-z0-9_-]{1,128}$/;
/** `/_blob/<id>` where a file names an upload; the id ends where its characters do. */
const BLOB_REF = /\/_blob\/([A-Za-z0-9_-]{1,128})(?![A-Za-z0-9_-])/g;
/** A `"blob": "<id>"` field, where a JSON file names an upload (a design system's asset and font records). */
const BLOB_FIELD = /"blob"\s*:\s*"([A-Za-z0-9_-]{1,128})"/g;
/** A `"blob"` or `"id"` field of a JSON file, rewritten where it names an upload that got a new id. */
const ID_FIELD = /"(blob|id)"(\s*:\s*)"([A-Za-z0-9_-]{1,128})"/g;
/** Files read for upload references, by extension. */
const TEXT_FILE = /\.(?:html?|json|css|m?js|svg|md|txt)$/i;
const JSON_FILE = /\.json$/i;
/** A page's files that may ask for capabilities, and how they ask: `use(` on `claude` or `openArtifacts`. */
const SCRIPT_FILE = /\.(?:html?|m?js)$/i;
const USES_CAPABILITIES = /\b(?:claude|openArtifacts?)\s*\??\.\s*use\s*\(/;

/** Where claude.ai's runtime begins and ends in the document it serves of a page. */
const RUNTIME_OPEN = '<!-- frame-runtime -->';
const RUNTIME_CLOSE = '<!-- /frame-runtime -->';

/** The upload of an artifact of this computer: 32 lowercase hex digits. */
const OWN_BLOB_ID = /^[0-9a-f]{32}$/;

/** claude.ai's answer cannot make a copy (502): it is not what its pages and content origins answer. */
const badAnswer = (message: string): OpenArtifactsError => new OpenArtifactsError('download_failed', message, { status: 502 });

/** Extensions by media type: the first of the table's extensions for each. */
const EXTENSION_OF: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const [ext, type] of Object.entries(MEDIA_TYPES)) {
    const bare = type.split(';')[0]!.trim().toLowerCase();
    if (!map.has(bare)) map.set(bare, ext);
  }
  return map;
})();

/** A loopback address with plain http (tests). */
const isLoopbackHttp = (url: URL): boolean => url.protocol === 'http:' && isLoopbackHostName(url.hostname);

/** Reads a link to an artifact of claude.ai, or refuses it (`invalid_argument`). */
export function claudeLinkOf(source: string): ClaudeArtifactLink {
  const link = parseClaudeArtifactLink(source);
  if (!link) throw new OpenArtifactsError('invalid_argument', `${plain(source) || 'That'} is not a link to an artifact shared on claude.ai.`, { fix: CLAUDE_LINK_FIX });
  return link;
}

/** A GET with nothing of this computer's in it, within its deadline; a redirect is answered, not followed. */
async function request(url: string, d: Deadline, accept: string): Promise<Response> {
  try {
    return await fetch(url, { method: 'GET', redirect: 'manual', credentials: 'omit', signal: d.stop ? AbortSignal.any([d.stop, d.timeout]) : d.timeout, headers: { accept } });
  } catch (error) {
    throw fetchFailure(error, url, d);
  }
}

/** Drops a body not read. */
const discard = (response: Response): void => void response.body?.cancel().catch(() => undefined);

/** The artifact is not there for anyone with the link: not shared publicly, or gone. */
const notShared = (link: ClaudeArtifactLink): OpenArtifactsError =>
  new OpenArtifactsError('not_found', `Nothing is shared publicly at ${link.pageUrl}: the link is wrong, the artifact is gone, or its owner shares it only with people they chose.`, {
    fix: 'Ask its owner to share it with anyone who has the link (on claude.ai, its Share menu), then give the link again.',
    status: 404,
  });

/**
 * claude.ai asked for a check that only a browser passes (Cloudflare's `cf-mitigated: challenge`): its 403 then says
 * nothing about whether the artifact is shared, and a copy does not take the check.
 */
function challenged(response: Response, url: string): void {
  if (response.headers.get('cf-mitigated')?.toLowerCase() !== 'challenge') return;
  throw new OpenArtifactsError('download_failed', `claude.ai answered ${url} with a check for a browser, which a copy does not take: the artifact cannot be read now.`, {
    fix: 'Try again later.',
    status: 502,
  });
}

/** A 200 answer, or the error its status means: 403 and 404 are a page not shared publicly, a redirect is refused. */
function ok(response: Response, url: string, link: ClaudeArtifactLink): Response {
  if (response.ok) return response;
  discard(response);
  challenged(response, url);
  if (response.status === 403 || response.status === 404 || response.status === 410) throw notShared(link);
  if (response.status >= 300 && response.status < 400) throw badAnswer(`${url} answered with a redirect (${response.status}), which a copy does not follow.`);
  throw new OpenArtifactsError('download_failed', `${url} answered ${response.status}.`, { status: 502 });
}

/** The content origin the artifact page names on its `<html>`, checked: its own uuid's, or on loopback a loopback one. */
async function frameOf(link: ClaudeArtifactLink, ms: number): Promise<string> {
  if (link.frame) return link.frame;
  const d = deadline(ms);
  const response = ok(await request(link.pageUrl, d, 'text/html'), link.pageUrl, link);
  const html = (await bodyOf(response, link.pageUrl, d, PAGE_MAX, () => badAnswer(`${link.pageUrl} sent more than ${PAGE_MAX} bytes.`))).toString('utf8');
  const tag = /<html\b[^>]*>/i.exec(html)?.[0] ?? '';
  const uuid = /\sdata-frame-uuid="([^"]*)"/.exec(tag)?.[1] ?? '';
  const host = /\sdata-frame-uchost="([^"]*)"/.exec(tag)?.[1] ?? '';
  if (!uuid || !host) throw badAnswer(`${link.pageUrl} is not an artifact page of claude.ai: it names no content origin.`);
  if (isLoopbackHttp(new URL(link.pageUrl))) {
    let origin: URL | null = null;
    try {
      origin = new URL(`http://${host}`);
    } catch {
      origin = null;
    }
    if (!origin || !isLoopbackHostName(origin.hostname) || origin.host !== host) throw badAnswer(`${link.pageUrl} names a content origin that is not on this computer (${plain(host)}).`);
    return origin.origin;
  }
  if (!CLAUDE_FRAME_UUID.test(uuid) || host !== `${uuid}.${CLAUDE_FRAME_DOMAIN}`) {
    throw badAnswer(`${link.pageUrl} names a content origin that is not claude.ai's (${plain(host)}).`);
  }
  return `https://${host}`;
}

/** The live version on the content origin: where `/_f/current/` redirects (`/_f/<ver>/`). */
async function versionOf(frame: string, link: ClaudeArtifactLink, ms: number): Promise<string> {
  const url = `${frame}/_f/current/`;
  const d = deadline(ms);
  const response = await request(url, d, 'text/html');
  discard(response);
  if (response.status < 300 || response.status >= 400) {
    ok(response, url, link);
    throw badAnswer(`${url} did not redirect to the artifact's live version.`);
  }
  let to: URL | null = null;
  try {
    to = new URL(response.headers.get('location') ?? '', url);
  } catch {
    to = null;
  }
  const version = to?.origin === frame ? /^\/_f\/([^/]+)\/$/.exec(to.pathname)?.[1] : undefined;
  if (!version || !VERSION.test(version)) throw badAnswer(`${url} redirected to ${plain(response.headers.get('location'))}, not to a version of the artifact.`);
  return version;
}

/** A file of the version, as `_files.json` lists it: its path, and its size and sha256 when the listing gives them. */
interface Listed {
  path: string;
  size?: number;
  sha256?: string;
}

/**
 * `_files.json` of the version: a list of paths, or an object of each path's `{size, sha256}`. `null` when it refuses
 * (403, 404) after `/_f/current/` redirected: the artifact is shared, as a page of one file.
 */
async function listingOf(frame: string, version: string, link: ClaudeArtifactLink, ms: number): Promise<Listed[] | null> {
  const url = `${frame}/_f/${version}/_files.json`;
  const d = deadline(ms);
  const answer = await request(url, d, 'application/json');
  if (answer.status === 403 || answer.status === 404) {
    discard(answer);
    challenged(answer, url);
    return null;
  }
  const response = ok(answer, url, link);
  const raw = await bodyOf(response, url, d, LISTING_MAX, () => badAnswer(`${url} sent more than ${LISTING_MAX} bytes.`));
  const body = jsonOf(raw) as { ver?: unknown; files?: unknown } | null;
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badAnswer(`${url} did not answer a JSON object.`);
  if (body.ver !== undefined && body.ver !== version) throw badAnswer(`${url} lists another version (${plain(body.ver)}).`);
  const files = body.files;
  if (Array.isArray(files)) return files.map((path, index) => (typeof path === 'string' ? { path } : badEntry(url, index)));
  if (files && typeof files === 'object') {
    return Object.entries(files as Record<string, unknown>).map(([path, about], index) => {
      if (!path) return badEntry(url, index);
      const entry = (about && typeof about === 'object' ? about : {}) as { size?: unknown; sha256?: unknown };
      // A size or sha256 the listing gives but that cannot be one refuses the copy: dropping it would copy the file unchecked.
      const size = entry.size;
      if (size !== undefined && !(typeof size === 'number' && Number.isSafeInteger(size) && size >= 0)) {
        throw badAnswer(`${url}: the size of ${plain(path)} is not a whole number of bytes (${plain(size)}).`);
      }
      const sha256 = entry.sha256;
      if (sha256 !== undefined && !(typeof sha256 === 'string' && /^[0-9a-f]{64}$/.test(sha256))) {
        throw badAnswer(`${url}: the sha256 of ${plain(path)} is not 64 lower-case hex digits (${plain(sha256)}).`);
      }
      return { path, ...(size !== undefined ? { size } : {}), ...(sha256 !== undefined ? { sha256 } : {}) } satisfies Listed;
    });
  }
  throw badAnswer(`${url} lists no files.`);
}

/** Bytes as JSON, or `null` when they are not. */
function jsonOf(raw: Buffer): unknown {
  try {
    return JSON.parse(raw.toString('utf8')) as unknown;
  } catch {
    return null;
  }
}

const badEntry = (url: string, index: number): never => {
  throw badAnswer(`${url}: files[${index}] is not a path.`);
};

/** Whether a listing is of an artifact made from one of Claude's types: its editor (`artifact-type/…`) or its `SKILL.md` is there. */
const typed = (paths: ReadonlySet<string>): boolean => paths.has('SKILL.md') || [...paths].some((path) => path.startsWith('artifact-type/'));

/** The name the type of a Claude artifact gives itself, `name:` in its `SKILL.md`'s front matter, or `''`. */
export function skillNameOf(text: string): string {
  const front = /^﻿?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1] ?? '';
  return /^name:[ \t]*(["']?)([^"'\r\n]*?)\1[ \t]*$/m.exec(front)?.[2]?.trim() ?? '';
}

/**
 * Which Claude artifact whose content stays on claude.ai a type's `SKILL.md` is of, or `null`: the name its front
 * matter gives ({@link CLAUDE_DOCS_SKILL} is the Claude Docs viewer's, `whiteboard`, `dashboard`, `sheets`), or, with
 * no front matter, Sheets' own heading (`# Claude Sheets`).
 */
export function claudeKindOf(skill: string): ClaudeHeldKind | null {
  const name = skillNameOf(skill);
  if (name === CLAUDE_DOCS_SKILL) return 'doc';
  if (name === 'sheets' || /^\s*# Claude Sheets\b/.test(skill)) return 'sheets';
  if (name === 'whiteboard' || name === 'dashboard') return name;
  return null;
}

/**
 * Which Claude artifact whose content stays on claude.ai an artifact made from a type is, from its `SKILL.md`: what
 * claude.ai shares of one is the type's editor and its `SKILL.md`. `null` when there is no `SKILL.md`, it names another
 * type, or it cannot be read: the refusal then says less, and is a refusal all the same.
 */
async function heldKindOf(base: string, listed: readonly Listed[], ms: number): Promise<ClaudeHeldKind | null> {
  const skill = listed.find((entry) => entry.path === 'SKILL.md');
  if (!skill || (skill.size !== undefined && skill.size > SKILL_MAX)) return null;
  try {
    const got = await fileOf(at(base, skill.path), skill, SKILL_MAX, ms, new AbortController().signal);
    return got ? claudeKindOf(got.bytes.toString('utf8')) : null;
  } catch {
    return null;
  }
}

/**
 * Why the artifact is not copied: what it is, told by its `SKILL.md` when it is one whose content stays on claude.ai
 * (with how to bring it over instead), else from its files.
 */
async function notCopied(link: ClaudeArtifactLink, base: string, listed: readonly Listed[], paths: ReadonlySet<string>, ms: number): Promise<OpenArtifactsError> {
  const held = await heldKindOf(base, listed, ms);
  if (held) return new OpenArtifactsError('unsupported', `${link.pageUrl} is ${CLAUDE_HELD[held].what}, so it cannot be copied from its link.`, { fix: CLAUDE_HELD[held].fix });
  const what = typed(paths) ? 'an artifact of a type Open Artifacts does not copy' : 'an artifact with no index.html';
  return new OpenArtifactsError('unsupported', `${link.pageUrl} is ${what}: Open Artifacts copies Claude's design canvases, slide decks, design systems and pages only.`, {
    fix: 'Give the link of a Claude design canvas, slide deck, design system or page, or ask for the artifact another way.',
  });
}

/**
 * A page's document as claude.ai serves it, without the runtime claude.ai injects into it: exactly the first block from
 * `<!-- frame-runtime -->` to `<!-- /frame-runtime -->`, when both are there and the first is inside `<head>`. Anything
 * else is left as it is.
 */
export function withoutClaudeRuntime(page: Buffer): Buffer {
  const open = page.indexOf(RUNTIME_OPEN);
  if (open === -1) return page;
  const close = page.indexOf(RUNTIME_CLOSE, open + RUNTIME_OPEN.length);
  const before = page.subarray(0, open).toString('latin1');
  if (close === -1 || !/<head\b[^>]*>/i.test(before) || /<\/head\s*>/i.test(before)) return page;
  return Buffer.concat([page.subarray(0, open), page.subarray(close + RUNTIME_CLOSE.length)]);
}

/** The document of a page of one file, `/_f/<ver>/`: HTML only, at most one file of a copy. */
async function documentOf(base: string, link: ClaudeArtifactLink, max: number, ms: number): Promise<Buffer> {
  const url = `${base}/`;
  const got = await fileOf(url, { path: 'index.html' }, max, ms, new AbortController().signal);
  if (!got) throw notShared(link);
  if (got.type !== 'text/html') throw badAnswer(`${url} answered ${plain(got.type) || 'something with no media type'}, not a page.`);
  return got.bytes;
}

/** One file from the content origin, at most `max` bytes, checked against its size and sha256 when they are known. */
async function fileOf(url: string, listed: { path: string; size?: number; sha256?: string }, max: number, ms: number, stop: AbortSignal): Promise<{ bytes: Buffer; type: string } | null> {
  const d = deadline(ms, stop);
  const response = await request(url, d, '*/*');
  if (!response.ok) {
    discard(response);
    challenged(response, url);
    if (response.status === 403 || response.status === 404 || response.status === 410) return null;
    throw new OpenArtifactsError('download_failed', `${url} answered ${response.status}${response.status >= 300 && response.status < 400 ? ', a redirect, which a copy does not follow' : ''}.`, { status: 502 });
  }
  const limit = listed.size ?? max;
  const bytes = await bodyOf(response, url, d, limit, () =>
    listed.size === undefined
      ? new OpenArtifactsError('too_large', `${listed.path} is more than one file of a copy may be (${max} bytes).`, { status: 413 })
      : new OpenArtifactsError('checksum_mismatch', `${listed.path} came with more than the ${listed.size} bytes its listing gives.`, { status: 502 }),
  );
  if (listed.size !== undefined && bytes.byteLength !== listed.size) {
    throw new OpenArtifactsError('checksum_mismatch', `${listed.path} came with ${bytes.byteLength} bytes, not the ${listed.size} its listing gives.`, { status: 502 });
  }
  if (listed.sha256 && createHash('sha256').update(bytes).digest('hex') !== listed.sha256) {
    throw new OpenArtifactsError('checksum_mismatch', `${listed.path} came with bytes whose sha256 is not the one its listing gives.`, { status: 502 });
  }
  return { bytes, type: (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase() };
}

/** Runs `work` on each item, six at a time; the first failure stops the rest and is thrown. */
async function eachAtOnce<T>(items: readonly T[], work: (item: T, stop: AbortSignal) => Promise<void>): Promise<void> {
  const stop = new AbortController();
  let next = 0;
  let failure: unknown = null;
  const worker = async (): Promise<void> => {
    while (!failure && next < items.length) {
      const item = items[next++]!;
      try {
        await work(item, stop.signal);
      } catch (error) {
        if (!failure) {
          failure = error;
          stop.abort();
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(WEB_SHARE_UPLOADS_AT_ONCE, items.length) }, worker));
  if (failure) throw failure;
}

/** A path's steps percent-encoded, after `base`. */
const at = (base: string, path: string): string => `${base}/${path.split('/').map(encodeURIComponent).join('/')}`;

/**
 * Downloads the design canvas, slide deck, design system or page a claude.ai link names and checks it; nothing is
 * written. Fails with `invalid_argument` (not such a link), `not_found` (not shared publicly, or gone), `unsupported`
 * (none of them), `download_failed` (an address that cannot be read, an answer that is not claude.ai's, a redirect),
 * `timeout`, `checksum_mismatch` or `too_large`.
 */
export async function fetchClaudeCopy(source: string, o: ClaudeCopyOptions = {}): Promise<ClaudeCopy> {
  const link = claudeLinkOf(source);
  const limits = { ...SHARE_COPY_LIMITS, ...o.limits };
  const answerMs = o.answerMs ?? SHARE_COPY_ANSWER_MS;
  const fileMs = o.fileMs ?? SHARE_COPY_FILE_MS;
  const frame = await frameOf(link, answerMs);
  const version = await versionOf(frame, link, answerMs);
  const base = `${frame}/_f/${version}`;
  const listed = await listingOf(frame, version, link, answerMs);

  // What is copied, by its path in the copy: a page of one file, else the files of the listing that the copy keeps.
  let kind: ClaudeCopyKind = CLAUDE_PAGE;
  const data = new Map<string, Buffer>();
  let total = 0;
  const count = (bytes: number): void => {
    total += bytes;
    if (total > limits.totalBytes) throw new OpenArtifactsError('too_large', `The ${kind.noun} holds more than a copy may hold (${limits.totalBytes} bytes).`, { status: 413 });
  };
  let wanted = 1;
  if (!listed) {
    const page = await documentOf(base, link, limits.fileBytes, fileMs);
    count(page.byteLength);
    data.set(CLAUDE_PAGE.index, withoutClaudeRuntime(page));
  } else {
    const paths = new Set(listed.map((entry) => entry.path));
    const found = CLAUDE_COPIES.find((each) => paths.has(each.index)) ?? (!typed(paths) && paths.has(CLAUDE_PAGE.index) ? CLAUDE_PAGE : undefined);
    if (!found) throw await notCopied(link, base, listed, paths, answerMs);
    kind = found;
    // A page's files are all its own; of another kind's, only `project/` (the rest is Claude's own editor).
    const kept = new Map<string, Listed>();
    for (const entry of listed) {
      if ((kind !== CLAUDE_PAGE && !entry.path.startsWith('project/')) || kept.has(entry.path)) continue;
      const problem = webSharePathProblem(entry.path);
      if (problem) throw badAnswer(`${base}/_files.json lists ${plain(entry.path)}: ${problem}.`);
      if (entry.size !== undefined && entry.size > limits.fileBytes) {
        throw new OpenArtifactsError('too_large', `${entry.path} is ${entry.size} bytes, more than one file of a copy may be (${limits.fileBytes}).`, { status: 413 });
      }
      kept.set(entry.path, entry);
    }
    wanted = kept.size;
    if (wanted > limits.files) throw new OpenArtifactsError('too_large', `The ${kind.noun} holds ${wanted} files, more than a copy may hold (${limits.files}).`, { status: 413 });
    await eachAtOnce([...kept.values()], async (entry, stop) => {
      const got = await fileOf(at(base, entry.path), entry, limits.fileBytes, fileMs, stop);
      if (!got) throw new OpenArtifactsError('download_failed', `${at(base, entry.path)} is listed but not there: the artifact may have changed while it was copied; try again.`, { status: 502 });
      count(got.bytes.byteLength);
      data.set(entry.path, got.bytes);
    });
    if (kind === CLAUDE_PAGE) data.set(CLAUDE_PAGE.index, withoutClaudeRuntime(data.get(CLAUDE_PAGE.index)!));
  }

  // The uploads its files name, read from the content origin.
  const named = new Set<string>();
  for (const [path, bytes] of data) {
    if (!TEXT_FILE.test(path)) continue;
    const text = bytes.toString('utf8');
    for (const match of text.matchAll(BLOB_REF)) if (BLOB_ID.test(match[1]!)) named.add(match[1]!);
    if (JSON_FILE.test(path)) for (const match of text.matchAll(BLOB_FIELD)) if (BLOB_ID.test(match[1]!)) named.add(match[1]!);
  }
  if (wanted + named.size > limits.files) {
    throw new OpenArtifactsError('too_large', `The ${kind.noun} holds ${wanted} files and ${named.size} uploads, more than a copy may hold (${limits.files}).`, { status: 413 });
  }
  const uploads = new Map<string, { id: string; type: string; bytes: Buffer }>();
  const missing: string[] = [];
  await eachAtOnce([...named], async (id, stop) => {
    const got = await fileOf(`${frame}/_blob/${encodeURIComponent(id)}`, { path: `/_blob/${id}` }, limits.fileBytes, fileMs, stop);
    if (!got) {
      missing.push(id);
      return;
    }
    count(got.bytes.byteLength);
    const own = OWN_BLOB_ID.test(id) ? id : createHash('sha256').update(got.bytes).digest('hex').slice(0, 32);
    uploads.set(id, { id: own, type: got.type, bytes: got.bytes });
  });

  // References to an upload that got a new id point at it.
  const renamed = new Map([...uploads].filter(([id, upload]) => id !== upload.id).map(([id, upload]) => [id, upload.id]));
  if (renamed.size) {
    for (const [path, bytes] of data) {
      if (!TEXT_FILE.test(path)) continue;
      const text = bytes.toString('utf8');
      let changed = text.replace(BLOB_REF, (whole, id: string) => (renamed.has(id) ? `/_blob/${renamed.get(id)}` : whole));
      if (JSON_FILE.test(path)) changed = changed.replace(ID_FIELD, (whole, key: string, colon: string, id: string) => (renamed.has(id) ? `"${key}"${colon}"${renamed.get(id)}"` : whole));
      if (changed !== text) data.set(path, Buffer.from(changed, 'utf8'));
    }
  }

  // A page's title is its `<title>`; an index that is not JSON has none (the import's checks say what is wrong with it).
  const index = kind === CLAUDE_PAGE ? { title: titleInHtml(data.get(kind.index)!.toString('utf8')) } : (jsonOf(data.get(kind.index)!) as { title?: unknown } | null);
  const title = typeof index?.title === 'string' ? plain(index.title) : '';

  const top = slugify(title || kind.folder);
  const mtime = new Date();
  const entries: ArchiveEntry[] = [];
  let files = 0;
  let bytes = 0;
  /** One file of the archive; `counted`: one of the copy's files or uploads, not what is written beside them. */
  const put = (name: string, data: Buffer, counted = true): void => {
    entries.push({ name: `${top}/${name}`, file: '', data, size: data.byteLength, mode: 0o644, mtime });
    if (!counted) return;
    files += 1;
    bytes += data.byteLength;
  };
  for (const [path, file] of data) put(path, file);
  const written = new Set<string>();
  for (const upload of uploads.values()) {
    // Two uploads with the same bytes and no id of their own are one file.
    if (written.has(upload.id)) continue;
    written.add(upload.id);
    if (kind !== CLAUDE_PAGE) {
      put(`_blobs/${upload.id}.${EXTENSION_OF.get(upload.type) ?? 'bin'}`, upload.bytes);
      continue;
    }
    // A page keeps an upload as its `assets` capability does: the bytes as `_blobs/<id>`, their media type beside them.
    const about = { contentType: upload.type || 'application/octet-stream', sizeBytes: upload.bytes.byteLength, createdAt: mtime.toISOString() };
    put(`_blobs/${upload.id}`, upload.bytes);
    put(`_blobs/${upload.id}.json`, Buffer.from(`${JSON.stringify(about)}\n`), false);
  }
  put('.artifact.json', Buffer.from(`${JSON.stringify({ type: kind.type }, null, 2)}\n`), false);
  const notes = missing.length
    ? [`${missing.length === 1 ? `An upload the ${kind.noun} names is` : `${missing.length} uploads the ${kind.noun} names are`} no longer on claude.ai, so the copy shows ${missing.length === 1 ? 'it' : 'them'} missing: ${missing.sort().map((id) => `/_blob/${id}`).join(', ')}.`]
    : [];
  if (kind === CLAUDE_PAGE && [...data].some(([path, file]) => SCRIPT_FILE.test(path) && USES_CAPABILITIES.test(file.toString('utf8')))) notes.push(CLAUDE_PAGE_CAPABILITIES_NOTE);
  return {
    link,
    kind,
    frame,
    version,
    title,
    archive: await zipBytes(entries),
    files,
    bytes,
    notes,
  };
}
