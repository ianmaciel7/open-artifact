/**
 * Sharing a local artifact to the web through the share service (the daemon's `webshare.*` routes), as the Share
 * panel's "Anyone with the link" section shows it. Pure: no DOM, no store, so it runs under `node --test`.
 *
 * The section never shows an error code by itself: every failure is a sentence that says what happened and what to do.
 */

import { webShareAccountUrl } from '@openartifactsai/protocol';
import type { ShellBoot, WebShareAccountView, WebShareEnded, WebShareErrorDetail, WebShareFacts, WebShareLeftOut, WebShareProgress, WebShareStatusView } from '@openartifactsai/protocol';
import { bytesText } from './format.ts';
import { hostLabel, type Said } from './publish.ts';

/** A failed `webshare.*` call as the daemon answered it (`ApiError`'s fields, with `current`). */
export interface WebShareFailure {
  code: string;
  message: string;
  /** 0: the daemon did not answer. */
  status: number;
  current?: WebShareErrorDetail;
}

/** Whether the section shows at all: the local daemon's own Shell, from a daemon that shares to the web. */
export function offersWebShare(boot: Pick<ShellBoot, 'webShare' | 'cloud' | 'typeServer'> | null): boolean {
  return !!boot && boot.webShare === true && !boot.cloud && !boot.typeServer;
}

/** The section's state, from what the daemon said. */
export type WebShareStage =
  /** Not loaded yet. */
  | 'loading'
  /** Sharing is off on this computer and this artifact is not shared: nothing to show. */
  | 'off'
  /** Not signed in to the share service. */
  | 'signed_out'
  /** Signed in, not shared. */
  | 'ready'
  /** The first upload runs. */
  | 'uploading'
  /** Shared: the link. */
  | 'shared';

/** Which state the section shows. A shared artifact shows its link (and Stop) whatever else holds. */
export function webShareStage(account: WebShareAccountView | null, status: WebShareStatusView | null): WebShareStage {
  if (!account || !status) return 'loading';
  if (status.share) return 'shared';
  if (!account.enabled) return 'off';
  if (status.progress && status.progress.kind === 'start' && isRunning(status.progress)) return 'uploading';
  return account.signedIn ? 'ready' : 'signed_out';
}

/** An upload still under way (not done, not failed). */
export function isRunning(progress: WebShareProgress | null | undefined): progress is WebShareProgress {
  return !!progress && progress.phase !== 'done' && progress.phase !== 'failed';
}

/** How far an upload is, 0 to 1 (by bytes when there are any, else by files). */
export function progressShare(progress: WebShareProgress): number {
  if (progress.phase === 'committing' || progress.phase === 'done') return 1;
  if (progress.bytes_total > 0) return Math.min(1, progress.bytes_done / progress.bytes_total);
  if (progress.files_total > 0) return Math.min(1, progress.files_done / progress.files_total);
  return 0;
}

/** An upload as a sentence: reading the files, sending so many bytes of the whole, finishing. */
export function progressText(progress: WebShareProgress): Said {
  switch (progress.phase) {
    case 'listing':
      return { key: 'wsListing' };
    case 'uploading':
      return { key: 'wsUploading', vars: { done: bytesText(progress.bytes_done), total: bytesText(progress.bytes_total) } };
    case 'committing':
      return { key: 'wsCommitting' };
    case 'done':
      return { key: 'wsUploaded' };
    case 'failed':
      return { key: 'wsUploadFailed' };
  }
}

/** What a first share leaves out, one sentence per kind (history, comments, the Dev panel's notes, the agent's session, hidden files, names). */
export function leftOutLines(left: WebShareLeftOut): Said[] {
  const lines: Said[] = [];
  if (left.history) lines.push({ key: left.history === 1 ? 'wsLeftHistoryOne' : 'wsLeftHistory', vars: { count: left.history } });
  if (left.comments) lines.push({ key: 'wsLeftComments' });
  if (left.notes) lines.push({ key: 'wsLeftNotes' });
  if (left.agent) lines.push({ key: 'wsLeftAgent' });
  if (left.hidden) lines.push({ key: left.hidden === 1 ? 'wsLeftHiddenOne' : 'wsLeftHidden', vars: { count: left.hidden } });
  if (left.unservable.length) {
    const some = left.unservable.slice(0, 3).join(', ') + (left.unservable.length > 3 ? ', …' : '');
    lines.push({ key: left.unservable.length === 1 ? 'wsLeftNamesOne' : 'wsLeftNames', vars: { count: left.unservable.length, names: some } });
  }
  return lines;
}

/** The file count and size a first share sends. */
export function factsLine(facts: Pick<WebShareFacts, 'files' | 'bytes'>): Said {
  return { key: facts.files === 1 ? 'wsFactsOne' : 'wsFacts', vars: { count: facts.files, size: bytesText(facts.bytes) } };
}

/** Which limit a `too_large` or `quota_exceeded` names, in words. */
function limitWords(detail: WebShareErrorDetail | undefined): Said | null {
  switch (detail?.limit) {
    case 'share_bytes':
      return { key: 'wsLimitShareBytes' };
    case 'file_bytes':
      return { key: 'wsLimitFileBytes' };
    case 'files':
      return { key: 'wsLimitFiles' };
    case 'shares':
      return { key: 'wsLimitShares' };
    case 'total_bytes':
      return { key: 'wsLimitTotalBytes' };
    case 'new_shares_per_day':
      return { key: 'wsLimitPerDay' };
    default:
      return null;
  }
}

/** Seconds as "a minute", "5 minutes", "2 hours" (rounded up), for when to try again. */
export function waitWords(seconds: number | undefined): Said {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return { key: 'wsWaitLater' };
  if (seconds < 60) {
    const count = Math.ceil(seconds);
    return { key: count === 1 ? 'wsWaitSecond' : 'wsWaitSeconds', vars: { count } };
  }
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return { key: minutes === 1 ? 'wsWaitMinute' : 'wsWaitMinutes', vars: { count: minutes } };
  const hours = Math.ceil(minutes / 60);
  return { key: hours === 1 ? 'wsWaitHour' : 'wsWaitHours', vars: { count: hours } };
}

/**
 * Why a first share cannot go, from `webshare.facts`'s refusal (or a start's failure with the same codes): the type
 * is not one the service shows yet, no viewer is new enough, too large, over the account's quota.
 */
export function refusalText(refusal: { code: string; message: string } & WebShareErrorDetail, translate: (said: Said) => string): string {
  return webShareFailureText({ code: refusal.code, message: refusal.message, status: 400, current: refusal }, '', translate);
}

/**
 * A failed `webshare.*` call as one sentence with what to do (never the code alone). `host` is the share service's
 * address. `translate` renders a nested phrase (a limit, a wait).
 */
export function webShareFailure(error: WebShareFailure, host: string): Said {
  const at = { host: host ? hostLabel(host) : '' };
  if (error.status === 0) return { key: 'pubNoDaemon' };
  switch (error.code) {
    case 'share_disabled':
      return { key: 'wsDisabled' };
    case 'not_granted':
      return { key: 'wsNotGranted' };
    case 'unauthorized':
      return { key: 'wsSignedOut', vars: at };
    case 'suspended':
      return { key: 'wsSuspended', vars: at };
    case 'forbidden':
      return { key: 'wsForbidden' };
    case 'rate_limited':
      return { key: 'wsRateLimited' };
    case 'quota_exceeded':
      return { key: 'wsQuota' };
    case 'too_large':
      return { key: 'wsTooLarge' };
    case 'unsupported_type':
      return { key: 'wsUnsupportedType' };
    case 'viewer_too_new':
      return { key: 'wsViewerTooNew' };
    case 'invalid_manifest':
      return { key: 'wsInvalidManifest', vars: { path: error.current?.path ?? '' } };
    case 'checksum_mismatch':
    case 'incomplete':
      return { key: 'wsKeptChanging' };
    case 'conflict':
      return /shared already/i.test(error.message) ? { key: 'wsAlreadyShared' } : /being uploaded/i.test(error.message) ? { key: 'wsBusy' } : /kept changing/i.test(error.message) ? { key: 'wsKeptChanging' } : { key: 'wsGone' };
    case 'not_found':
      return /not shared/i.test(error.message) ? { key: 'wsNotShared' } : { key: 'wsGone' };
    case 'connect_failed':
      return { key: 'wsOffline', vars: at };
    case 'denied':
      return { key: 'wsSignInDenied' };
    case 'expired':
      return { key: 'wsSignInExpired' };
    case 'cancelled':
      return { key: 'wsCancelled' };
    case 'invalid_argument':
    case 'invalid_request':
      return { key: 'wsFailed', vars: { error: error.message } };
    default:
      return error.status === 413 ? { key: 'wsTooLarge' } : error.status === 429 ? { key: 'wsRateLimited' } : { key: 'wsFailed', vars: { error: error.message } };
  }
}

/** {@link webShareFailure} as text, with the limit or the wait it names added. */
export function webShareFailureText(error: WebShareFailure, host: string, translate: (said: Said) => string): string {
  const said = webShareFailure(error, host);
  const head = translate(said);
  if (error.code === 'rate_limited' || (error.status === 429 && said.key === 'wsRateLimited')) return `${head} ${translate({ key: 'wsTryAgainIn', vars: { wait: translate(waitWords(error.current?.retry_after)) } })}`;
  if (said.key === 'wsTooLarge' || said.key === 'wsQuota') {
    const limit = limitWords(error.current);
    return limit ? `${head} ${translate(limit)}` : head;
  }
  return head;
}

/**
 * What the panel says about automatic updates, or `null`: the last one failed (with why), or the service keeps limiting
 * them (with when the next try is, `clock` rendering `next_at`). A single rate limit is not said: the daemon waits.
 */
export function autoNote(auto: WebShareStatusView['auto'], clock: (iso: string) => string): Said | null {
  if (!auto.last_error) return null;
  if (auto.code === 'rate_limited' && auto.next_at) return { key: 'wsAutoRateLimited', vars: { time: clock(auto.next_at) } };
  return { key: 'wsAutoFailed', vars: { error: auto.last_error } };
}

/** A share that ended without this computer stopping it: stopped elsewhere, taken down (with the reason), or gone. */
export function endedText(ended: WebShareEnded): Said {
  if (ended.status === 'removed') return ended.reason ? { key: 'wsRemovedReason', vars: { reason: ended.reason } } : { key: 'wsRemoved' };
  if (ended.status === 'revoked') return { key: 'wsRevokedElsewhere' };
  return { key: 'wsGoneElsewhere' };
}

/** Where all of the person's shares are managed: the share service's own page for them. */
export function manageUrl(endpoint: string): string {
  return webShareAccountUrl(endpoint);
}
