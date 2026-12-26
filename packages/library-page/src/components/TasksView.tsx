/**
 * The Tasks tab: what a person asked their agents for, grouped by where it stands, with what waits for the person
 * first. The site keeps the tasks (`@openartifactsai/protocol`'s site-tasks.ts); the host hands the page its routes as
 * {@link TasksApi}, and without them the page has no such tab.
 *
 * A row says, from the left: how much it matters, where it stands, the title, its folder, the day it is wanted by and
 * who has it. Opening one shows the request, the result, the marks the person may change (the same ones an agent may),
 * what they can do to it in its state, and its history with a box to comment.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { SITE_TASK_PRIORITIES, SITE_TASK_STATUSES, SITE_TASK_TITLE_MAX, siteTaskOwnerMay, type SiteTask, type SiteTaskEvent, type SiteTaskList, type SiteTaskOwnerAction, type SiteTaskPriority, type SiteTaskStatus } from '@openartifactsai/protocol';
import type { TasksApi } from '../api.ts';
import { usePageEnv } from '../env.tsx';
import type { Key, Translate } from '../i18n.ts';
import { actorName, createTaskListGuard, holderName, mergeTaskView } from '../tasks-view.ts';
import { since, useNow } from '../time.ts';
import { Dialog } from './Dialog.tsx';

export { actorName, createTaskListGuard, holderName, mergeTaskView };

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A task's `current` state off a refused write, when the site sent one. */
const currentOf = (error: unknown): SiteTask | null => {
  const body = (error as { body?: { current?: SiteTask } } | null)?.body;
  return body && typeof body.current === 'object' && body.current !== null ? body.current : null;
};

function StatusMark({ status }: { status: SiteTaskStatus }) {
  return <span className="oa-task-status" data-status={status} aria-hidden="true" />;
}

function PriorityMark({ priority, t }: { priority?: SiteTaskPriority; t: Translate }) {
  const label = t(`tasks.priority.${priority ?? 'none'}` as Key);
  return (
    <span className="oa-task-priority" data-priority={priority ?? 'none'} role="img" aria-label={t('tasks.priority.label', { priority: label })} title={label}>
      <i /><i /><i />
    </span>
  );
}

/** A day (`2026-12-30`) in the page's words. */
function dayWords(day: string, t: Translate): string {
  const at = new Date(`${day}T12:00:00`);
  return Number.isNaN(at.getTime()) ? day : at.toLocaleDateString(t('time.locale'), { day: 'numeric', month: 'short' });
}

/** One history entry as a sentence. */
function entryWords(entry: SiteTaskEvent, t: Translate): string {
  if (entry.type === 'comment') return entry.text ?? '';
  if (entry.type === 'changed') {
    const [mark, value = ''] = (entry.text ?? '').split('=');
    if (mark === 'priority') return t('tasks.event.priority', { value: t(`tasks.priority.${value || 'none'}` as Key) });
    if (mark === 'due_on') return value ? t('tasks.event.due', { value: dayWords(value, t) }) : t('tasks.event.due.none');
    return t(mark === 'detail' ? 'tasks.event.detail' : 'tasks.event.title');
  }
  const words = t(`tasks.event.${entry.type}` as Key);
  return entry.text ? `${words}: ${entry.text}` : words;
}

const OWNER_BUTTONS: readonly { action: Exclude<SiteTaskOwnerAction, 'comment' | 'set'>; primary?: boolean }[] = [
  { action: 'approve', primary: true },
  { action: 'refuse' },
  { action: 'check', primary: true },
  { action: 'send_back' },
  { action: 'reopen' },
  { action: 'stop' },
];

function TaskDialog({ task, api, onChange, onClose, returnFocus }: { task: SiteTask; api: TasksApi; onChange(task: SiteTask): void; onClose(): void; returnFocus?: HTMLElement | null }) {
  const { t } = usePageEnv();
  const now = useNow();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [comment, setComment] = useState('');
  const [full, setFull] = useState<SiteTask>(task);
  useEffect(() => {
    setFull((current) => mergeTaskView(current, task));
  }, [task]);
  // A closed task comes off the list without its history: read it once per task version.
  const needsHistory = full.history === undefined;
  useEffect(() => {
    if (!needsHistory) return;
    let active = true;
    const targetId = task.id;
    const targetEtag = task.etag;
    void api.read(targetId).then((read) => {
      if (!active) return;
      setFull((current) => {
        if (current.id !== targetId || read.etag < targetEtag) return current;
        return mergeTaskView(current, read);
      });
    }).catch(() => undefined);
    return () => { active = false; };
  }, [api, needsHistory, task.id, task.etag]);

  const run = async (body: Parameters<TasksApi['act']>[0]): Promise<boolean> => {
    setBusy(true);
    setError('');
    try {
      onChange(await api.act({ ...body, etag: full.etag }));
      return true;
    } catch (failure) {
      const current = currentOf(failure);
      if (current) onChange(current);
      setError(current ? t('tasks.changed') : message(failure));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const send = (event: FormEvent) => {
    event.preventDefault();
    const text = comment.trim();
    if (!text || busy) return;
    void run({ id: full.id, action: 'comment', text }).then((done) => { if (done) setComment(''); });
  };
  const open = full.status !== 'feito';
  const where = full.status === 'voce' ? t(`tasks.reason.${full.reason ?? 'conferir'}` as Key) : full.status === 'feito' ? t(`tasks.outcome.${full.outcome ?? 'feita'}` as Key) : '';

  return (
    <Dialog label={full.title} onClose={onClose} wide testId="task-dialog" {...(returnFocus ? { returnFocus } : {})}>
      <div className="oa-task-sheet">
        <h2>{full.title}</h2>
        <dl className="oa-task-props">
          <dt>{t('tasks.prop.status')}</dt>
          <dd><StatusMark status={full.status} />{t(`tasks.status.${full.status}` as Key)}{where ? ` · ${where}` : ''}</dd>
          <dt>{t('tasks.prop.holder')}</dt>
          <dd>{holderName(full) || t('tasks.holder.none')}</dd>
          <dt><label htmlFor="oa-task-priority">{t('tasks.prop.priority')}</label></dt>
          <dd>
            <select id="oa-task-priority" value={full.priority ?? ''} disabled={!open || busy} onChange={(event) => void run({ id: full.id, action: 'set', priority: (event.target.value || null) as SiteTaskPriority | null })}>
              <option value="">{t('tasks.priority.none')}</option>
              {SITE_TASK_PRIORITIES.map((priority) => <option key={priority} value={priority}>{t(`tasks.priority.${priority}` as Key)}</option>)}
            </select>
          </dd>
          <dt><label htmlFor="oa-task-due">{t('tasks.prop.due')}</label></dt>
          <dd><input id="oa-task-due" type="date" value={full.due_on ?? ''} disabled={!open || busy} onChange={(event) => void run({ id: full.id, action: 'set', due_on: event.target.value || null })} /></dd>
          <dt>{t('tasks.prop.opened')}</dt>
          <dd>{actorName(full.opened_by)}</dd>
          <dt>{t('tasks.prop.folder')}</dt>
          <dd>{full.folder?.name ?? t('tasks.folder.none')}</dd>
        </dl>
        {full.detail && (<><h3>{t('tasks.detail')}</h3><p className="oa-task-text">{full.detail}</p></>)}
        {full.result && (
          <>
            <h3>{t('tasks.result')}</h3>
            <p className="oa-task-text">{full.result}</p>
            {full.where_to_see && <p className="oa-task-text"><b>{t('tasks.where')}</b> {full.where_to_see}</p>}
            {full.not_checked && <p className="oa-task-text"><b>{t('tasks.notChecked')}</b> {full.not_checked}</p>}
          </>
        )}
        <div className="oa-task-actions">
          {OWNER_BUTTONS.filter(({ action }) => siteTaskOwnerMay(full, action)).map(({ action, primary }) => (
            <button key={action} type="button" className="oa-btn" data-testid={`task-${action}`} {...(primary ? { 'data-primary': 'true' } : {})} disabled={busy} onClick={() => void run({ id: full.id, action })}>
              {t(`tasks.act.${action}` as Key)}
            </button>
          ))}
        </div>
        {error && <p className="oa-field-error" role="alert">{error}</p>}
        <h3>{t('tasks.history')}</h3>
        <ol className="oa-task-history">
          {(full.history ?? []).map((entry) => (
            <li key={entry.seq} data-type={entry.type}>
              <span className="oa-task-who">{actorName(entry.by)}</span>
              <span className="oa-task-entry">{entryWords(entry, t)}</span>
              <time dateTime={entry.at}>{since(entry.at, now, t)}</time>
            </li>
          ))}
        </ol>
        {open && (
          <form className="oa-task-comment" onSubmit={send}>
            <textarea value={comment} aria-label={t('tasks.comment.label')} placeholder={t('tasks.comment.label')} rows={2} maxLength={4000} onChange={(event) => setComment(event.target.value)} />
            <button type="submit" className="oa-btn" disabled={busy || !comment.trim()}>{t('tasks.comment.send')}</button>
          </form>
        )}
      </div>
    </Dialog>
  );
}

/** The Tasks tab. */
export function TasksView({ api }: { api: TasksApi }) {
  const { t } = usePageEnv();
  const now = useNow();
  const [list, setList] = useState<SiteTaskList | null>(null);
  const [error, setError] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const listGuard = useRef(createTaskListGuard());

  const load = useCallback(() => {
    const seq = listGuard.current.next();
    api.list().then(
      (answer) => {
        if (!listGuard.current.isCurrent(seq)) return;
        setList(answer);
        setError('');
      },
      (failure: unknown) => {
        if (!listGuard.current.isCurrent(seq)) return;
        setError(message(failure));
      },
    );
  }, [api]);
  useEffect(() => {
    load();
    // Agents change tasks while the page is open: look again when the person comes back to it, and every half minute.
    const timer = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 30_000);
    const seen = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', seen);
    return () => {
      listGuard.current.invalidate();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', seen);
    };
  }, [load]);

  const put = useCallback((task: SiteTask) => {
    setList((before) => (before ? { ...before, tasks: before.tasks.some((one) => one.id === task.id) ? before.tasks.map((one) => (one.id === task.id ? task : one)) : [task, ...before.tasks] } : before));
    load();
  }, [load]);
  const ask = (event: FormEvent) => {
    event.preventDefault();
    const clean = title.trim();
    if (!clean || busy) return;
    setBusy(true);
    api.create({ title: clean }).then((task) => { setTitle(''); setError(''); put(task); }).catch((failure: unknown) => setError(message(failure))).finally(() => setBusy(false));
  };
  const groups = useMemo(() => SITE_TASK_STATUSES.map((status) => ({ status, tasks: (list?.tasks ?? []).filter((task) => task.status === status) })), [list]);
  const opened = openId === null ? undefined : list?.tasks.find((task) => task.id === openId);

  return (
    <section className="oa-tasks" data-testid="tasks-view" aria-label={t('tasks.tab')}>
      <form className="oa-task-ask" onSubmit={ask}>
        <input value={title} aria-label={t('tasks.ask')} placeholder={t('tasks.ask')} maxLength={SITE_TASK_TITLE_MAX} data-testid="task-ask" onChange={(event) => setTitle(event.target.value)} />
        <button type="submit" className="oa-btn" data-primary="true" disabled={busy || !title.trim()}>{t('tasks.ask.send')}</button>
      </form>
      {error && <p className="oa-field-error" role="alert">{error}</p>}
      {list === null && !error && <p className="oa-task-empty" role="status">{t('tasks.loading')}</p>}
      {list !== null && groups.map(({ status, tasks }) => (
        <section key={status} className="oa-task-group" data-status={status}>
          <h2><StatusMark status={status} />{t(`tasks.status.${status}` as Key)}<span>{tasks.length}</span></h2>
          {tasks.length === 0 ? <p className="oa-task-empty">{t('tasks.empty')}</p> : (
            <ul>
              {tasks.map((task) => (
                <li key={task.id}>
                  <button type="button" className="oa-task-row" data-testid="task-row" onClick={(event) => { setOpener(event.currentTarget); setOpenId(task.id); }}>
                    <PriorityMark {...(task.priority ? { priority: task.priority } : {})} t={t} />
                    <StatusMark status={task.status} />
                    <span className="oa-task-title">{task.title}</span>
                    {task.status === 'voce' && <span className="oa-task-chip" data-wait="true">{t(`tasks.reason.${task.reason ?? 'conferir'}` as Key)}</span>}
                    {task.due_on && task.status !== 'feito' && <span className="oa-task-due">{t('tasks.due', { day: dayWords(task.due_on, t) })}</span>}
                    {task.folder && <span className="oa-task-chip">{task.folder.name}</span>}
                    <span className="oa-task-when">{since(task.updated_at, now, t)}</span>
                    <span className="oa-task-holder" data-none={holderName(task) ? undefined : 'true'}>{holderName(task) || t('tasks.holder.none')}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
      {opened && <TaskDialog key={opened.id} task={opened} api={api} onChange={put} onClose={() => setOpenId(null)} returnFocus={opener} />}
    </section>
  );
}
