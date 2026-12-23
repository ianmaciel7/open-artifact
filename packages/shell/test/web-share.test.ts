/**
 * The Share panel's "Anyone with the link" logic (lib/web-share.ts): when the section shows and in which state, the
 * upload's progress, what a first share leaves out, and every failure as a sentence (never a bare code), in English and
 * Chinese; and the API helpers' routes, with a failure's `current` kept.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { WEB_SHARE_ERROR_CODES, WEB_SHARE_ROUTES, type WebShareAccountView, type WebShareProgress, type WebShareStatusView } from '@openartifactsai/protocol';
import { ApiError, createLibraryApi } from '../src/lib/api.ts';
import { translate, type MessageKey } from '../src/lib/i18n.ts';
import type { Said } from '../src/lib/publish.ts';
import {
  autoNote,
  endedText,
  factsLine,
  leftOutLines,
  manageUrl,
  offersWebShare,
  progressShare,
  progressText,
  refusalText,
  waitWords,
  webShareFailure,
  webShareFailureText,
  webShareStage,
} from '../src/lib/web-share.ts';

const en = (said: Said): string => translate('en', said.key, said.vars);
const zh = (said: Said): string => translate('zh-CN', said.key, said.vars);

const account = (over: Partial<WebShareAccountView> = {}): WebShareAccountView => ({ enabled: true, endpoint: 'https://open-artifacts.ai', signedIn: true, user: { id: 'u', name: 'Pat' }, device: null, ...over });
const progress = (over: Partial<WebShareProgress> = {}): WebShareProgress => ({ phase: 'uploading', kind: 'start', files_done: 1, files_total: 4, bytes_done: 250, bytes_total: 1000, files_kept: 0, error: null, code: null, at: '2026-01-01T00:00:00.000Z', ...over });
const status = (over: Partial<WebShareStatusView> = {}): WebShareStatusView => ({ id: 'art_1', enabled: true, share: null, progress: null, auto: { on: false, next_at: null, last_error: null, code: null }, behind: false, ended: null, ...over });
const share = { id: 's1', url: 'https://openartifacts.net/a/s1', endpoint: 'https://open-artifacts.ai', content_id: 'c1', updated_at: '2026-01-01T00:00:00.000Z', allow_copy: true, auto: false, digest: 'd' };

describe('when the section shows', () => {
  it('only on the local daemon that can share: not a cloud host, not a type server, not an older daemon', () => {
    assert.equal(offersWebShare({ webShare: true }), true);
    assert.equal(offersWebShare({ webShare: true, cloud: { role: 'owner' } as never }), false);
    assert.equal(offersWebShare({ webShare: true, typeServer: { role: 'owner' } as never }), false);
    assert.equal(offersWebShare({}), false);
    assert.equal(offersWebShare(null), false);
  });

  it('its state: loading, off, signed out, ready, uploading, shared; a shared artifact shows its link even with sharing off', () => {
    assert.equal(webShareStage(null, status()), 'loading');
    assert.equal(webShareStage(account(), null), 'loading');
    assert.equal(webShareStage(account({ enabled: false }), status()), 'off');
    assert.equal(webShareStage(account({ enabled: false }), status({ share })), 'shared');
    assert.equal(webShareStage(account({ enabled: false, signedIn: false }), status({ share })), 'shared');
    assert.equal(webShareStage(account({ signedIn: false }), status()), 'signed_out');
    assert.equal(webShareStage(account(), status()), 'ready');
    assert.equal(webShareStage(account(), status({ progress: progress() })), 'uploading');
    assert.equal(webShareStage(account(), status({ progress: progress({ phase: 'failed' }) })), 'ready');
    assert.equal(webShareStage(account(), status({ progress: progress({ kind: 'update' }) })), 'ready');
  });
});

describe('the upload and the confirmation', () => {
  it('progress by bytes, else by files; a sentence per phase', () => {
    assert.equal(progressShare(progress()), 0.25);
    assert.equal(progressShare(progress({ bytes_total: 0 })), 0.25);
    assert.equal(progressShare(progress({ phase: 'committing' })), 1);
    assert.equal(en(progressText(progress())), 'Sending 250 B of 1000 B…');
    assert.equal(zh(progressText(progress())), '正在发送 250 B / 1000 B…');
    assert.equal(en(progressText(progress({ bytes_done: 1536, bytes_total: 3 * 1024 * 1024 }))), 'Sending 1.5 KB of 3.0 MB…');
    for (const phase of ['listing', 'committing', 'done', 'failed'] as const) assert.ok(en(progressText(progress({ phase }))).length > 3);
  });

  it('what a first share sends and leaves out', () => {
    assert.equal(en(factsLine({ files: 1, bytes: 2048 })), '1 file, 2.0 KB');
    assert.equal(en(factsLine({ files: 3, bytes: 10 })), '3 files, 10 B');
    assert.deepEqual(leftOutLines({ history: 0, comments: false, agent: false, hidden: 0, unservable: [] }), []);
    const lines = leftOutLines({ history: 4, comments: true, agent: true, hidden: 2, unservable: ['a', 'b', 'c', 'd'] }).map(en);
    assert.deepEqual(lines, ['its version history (4 files)', 'its comments', 'the agent’s session and working files', '2 hidden or temporary files', '4 files whose names the web cannot serve (a, b, c, …)']);
    assert.equal(leftOutLines({ history: 4, comments: true, agent: true, hidden: 0, unservable: [] }).map(zh).join('；'), '版本历史（4 个文件）；评论；智能体的会话和工作文件');
    const notes = leftOutLines({ history: 0, comments: false, notes: 2, agent: false, hidden: 0, unservable: [] });
    assert.deepEqual([...notes.map(en), ...notes.map(zh)], ['your Dev panel notes and their pictures', '你在 Dev 面板中的笔记及其图片']);
    // One of a kind reads as one: no "1 hidden or temporary files".
    const ones = leftOutLines({ history: 1, comments: false, agent: false, hidden: 1, unservable: ['a?b'] });
    assert.deepEqual(ones.map(en), ['its version history (1 file)', '1 hidden or temporary file', '1 file whose name the web cannot serve (a?b)']);
    assert.deepEqual(ones.map(zh), ['版本历史（1 个文件）', '1 个隐藏或临时文件', '1 个文件名网页无法提供的文件（a?b）']);
  });

  it('a refusal in the facts says why, in plain words', () => {
    assert.equal(refusalText({ code: 'unsupported_type', message: 'x', types: ['slides'] }, en), 'The share service cannot show this kind of artifact yet.');
    assert.equal(refusalText({ code: 'too_large', message: 'x', limit: 'share_bytes', value: 9 }, en), 'It is too large to share. Remove big files from its folder: one share can hold only so much.');
    assert.equal(refusalText({ code: 'quota_exceeded', message: 'x', limit: 'shares' }, zh), '你的账号没有空间放下它了。 你的分享数已达到账号上限：停止一个不再需要的分享。');
  });
});

describe('failures as sentences', () => {
  const host = 'https://open-artifacts.ai';
  it('every service code and the daemon’s own become a sentence that is not the code', () => {
    const codes = [...WEB_SHARE_ERROR_CODES, 'share_disabled', 'not_granted', 'connect_failed', 'cancelled', 'error', 'server_failed', 'invalid_argument'];
    for (const code of codes) {
      for (const say of [en, zh]) {
        const text = webShareFailureText({ code, message: `boom ${code}`, status: 400 }, host, say);
        assert.ok(text.length > 2, code);
        assert.notEqual(text.trim(), code);
        assert.doesNotMatch(text, /\{[a-z]+\}/, `${code}: every value filled`);
      }
    }
  });

  it('rate_limited says when to try again; too large and over quota name the limit', () => {
    assert.equal(webShareFailureText({ code: 'rate_limited', message: '', status: 429, current: { retry_after: 120 } }, host, en), 'Too many shares or updates for now. Try again in 2 minutes.');
    assert.equal(webShareFailureText({ code: 'rate_limited', message: '', status: 429, current: { retry_after: 30 } }, host, zh), '分享或更新太频繁了。 请过 30 秒后再试。');
    assert.equal(webShareFailureText({ code: 'rate_limited', message: '', status: 429 }, host, en), 'Too many shares or updates for now. Try again in a little while.');
    assert.equal(en(waitWords(3600)), 'an hour');
    assert.equal(en(waitWords(1)), 'a second');
    assert.equal(en(waitWords(0.4)), 'a second');
    assert.equal(en(waitWords(2)), '2 seconds');
    assert.equal(en(waitWords(60)), 'a minute');
    assert.equal(en(waitWords(7201)), '3 hours');
    assert.equal(webShareFailureText({ code: 'too_large', message: '', status: 413, current: { limit: 'file_bytes', value: 1 } }, host, en), 'It is too large to share. One of its files is over the size a single file may have.');
    assert.equal(webShareFailureText({ code: 'quota_exceeded', message: '', status: 403, current: { limit: 'new_shares_per_day' } }, host, en), 'Your account has no room for this. You made as many new shares today as your account allows.');
  });

  it('signed out, suspended, offline, the daemon not answering, a share gone or taken down', () => {
    assert.equal(en(webShareFailure({ code: 'unauthorized', message: '', status: 401 }, host)), 'You are signed out of open-artifacts.ai. Sign in again, then try again.');
    assert.equal(en(webShareFailure({ code: 'suspended', message: '', status: 403 }, host)), 'Your account on open-artifacts.ai is suspended, so nothing can be shared or updated.');
    assert.equal(en(webShareFailure({ code: 'connect_failed', message: '', status: 502 }, host)), "Can't reach open-artifacts.ai. Check your connection, then try again.");
    assert.equal(webShareFailure({ code: 'whatever', message: '', status: 0 }, host).key, 'pubNoDaemon');
    assert.equal(webShareFailure({ code: 'conflict', message: 'art_1 is shared already (x).', status: 409 }, host).key, 'wsAlreadyShared');
    assert.equal(webShareFailure({ code: 'conflict', message: 'The share is removed.', status: 409 }, host).key, 'wsGone');
    assert.equal(webShareFailure({ code: 'not_found', message: 'art_1 is not shared to the web.', status: 404 }, host).key, 'wsNotShared');
    assert.equal(en(endedText({ status: 'removed', url: 'u', reason: 'Reported.', at: '' })), 'The share service took this link down: Reported.');
    assert.equal(zh(endedText({ status: 'removed', url: 'u', at: '' })), '分享服务撤下了这个链接。');
    assert.equal(endedText({ status: 'revoked', url: 'u', at: '' }).key, 'wsRevokedElsewhere');
    assert.equal(endedText({ status: 'gone', url: 'u', at: '' }).key, 'wsGoneElsewhere');
  });

  it('automatic updates: a failure is said; a rate limit that keeps happening says when the next try is', () => {
    const clock = (iso: string): string => iso.slice(11, 16);
    assert.equal(autoNote({ on: true, next_at: null, last_error: null, code: null }, clock), null);
    assert.equal(en(autoNote({ on: true, next_at: '2026-01-01T10:00:00.000Z', last_error: 'Boom.', code: 'server_failed' }, clock)!), 'The last automatic update failed: Boom.');
    const limited = autoNote({ on: true, next_at: '2026-01-01T10:05:00.000Z', last_error: 'Slow down.', code: 'rate_limited' }, clock)!;
    assert.equal(en(limited), 'The share service is limiting updates for now. The next automatic update is at 10:05.');
    assert.equal(zh(limited), '分享服务暂时限制了更新次数。下一次自动更新在 10:05。');
  });

  it('every ws* message has a Chinese one', () => {
    const keys = ['wsTitle', 'wsIntro', 'wsStopBody', 'wsOffShared', 'deleteWebShared', 'deletedWebShared', 'wsSharedMark'] as MessageKey[];
    for (const key of keys) assert.notEqual(translate('zh-CN', key), translate('en', key), key);
  });

  it('manage all shares is the service’s own page for them', () => {
    assert.equal(manageUrl('https://open-artifacts.ai/api'), 'https://open-artifacts.ai/account');
    assert.equal(manageUrl('http://localhost:8788'), 'http://localhost:8788/account');
    assert.equal(manageUrl('not a url'), 'not a url');
  });
});

describe('the API helpers', () => {
  it('call the webshare routes, and keep what a failure carries in current', async () => {
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    const fetch = async (url: string, init?: RequestInit): Promise<Response> => {
      calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.includes(WEB_SHARE_ROUTES.start)) return new Response(JSON.stringify({ code: 'rate_limited', message: 'Slow down.', current: { retry_after: 60 } }), { status: 429 });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    const api = createLibraryApi({ fetch });
    await api.webShareSignIn();
    await api.webShareStatus('art_1');
    await api.webShareSettings('art_1', { auto: true });
    await assert.rejects(api.webShareStart('art_1', false), (error: unknown) => error instanceof ApiError && error.code === 'rate_limited' && error.current?.retry_after === 60);
    assert.deepEqual(calls[0], { url: `/api/open-artifacts.${WEB_SHARE_ROUTES.signIn}`, method: 'POST', body: { browse: false, app: 'desktop' } });
    assert.equal(calls[1]!.url, `/api/open-artifacts.${WEB_SHARE_ROUTES.status}?id=art_1`);
    assert.deepEqual(calls[2]!.body, { id: 'art_1', auto: true });
    assert.deepEqual(calls[3]!.body, { id: 'art_1', allow_copy: false });
  });
});
