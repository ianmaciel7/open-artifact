/**
 * The Tasks tab: what a person asked their agents for, grouped by where it stands, with what waits for the person
 * first. The site keeps the tasks (`@openartifactsai/protocol`'s site-tasks.ts); the host hands the page its routes as
 * {@link TasksApi}, and without them the page has no such tab.
 *
 * A row says, from the left: how much it matters, where it stands, the title, its folder, the day it is wanted by and
 * who has it. Opening one shows the request, the result, the marks the person may change (the same ones an agent may),
 * what they can do to it in its state, and its history with a box to comment.
 *
 * The same tasks show as a list or as a board (one column a state). The Display panel says which, the order, whether
 * done tasks and empty groups show, and which marks a row or a card carries; the browser keeps the choice. The panel,
 * the order of a row's marks and the board's card follow ln-dev7/circle (MIT, see NOTICE), rewritten for this page.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { SITE_TASK_PRIORITIES, SITE_TASK_STATUSES, SITE_TASK_TITLE_MAX, siteTaskOwnerMay, type SiteTask, type SiteTaskEvent, type SiteTaskList, type SiteTaskOwnerAction, type SiteTaskPriority, type SiteTaskStatus } from '@openartifactsai/protocol';
import type { TasksApi } from '../api.ts';
import { TASK_DISPLAY, TASK_DISPLAY_KEY, TASK_MARKS, TASK_ORDERS, TASK_FILTER_FIELDS, TASK_VIEWS, filterTasks, orderTasks, readTaskDisplay, taskFilterValues, type TaskDisplay, type TaskFilter, type TaskFilterField, type TaskMark, type TaskOrder } from '../task-display.ts';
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
  const [display, setDisplay] = useState<TaskDisplay>(() => { try { return readTaskDisplay(localStorage.getItem(TASK_DISPLAY_KEY)); } catch { return TASK_DISPLAY; } });
  const [panel, setPanel] = useState(false);
  const [filtering, setFiltering] = useState<TaskFilterField | ''>('');
  const [filterOpen, setFilterOpen] = useState(false);
  const show = (next: Partial<TaskDisplay>) => setDisplay((before) => {
    const made = { ...before, ...next };
    try { localStorage.setItem(TASK_DISPLAY_KEY, JSON.stringify(made)); } catch { /* A browser that keeps nothing: the choice lasts while the page is open. */ }
    return made;
  });
  const marks = (mark: TaskMark) => !display.hide.includes(mark);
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
  const locale = t('time.locale');
  const groups = useMemo(() => {
    const ordered = orderTasks(filterTasks(list?.tasks ?? [], display.filters), display.order, locale);
    return SITE_TASK_STATUSES.map((status) => ({ status, tasks: ordered.filter((task) => task.status === status) }))
      .filter(({ status, tasks }) => (status !== 'feito' || display.done) && (tasks.length > 0 || display.empty));
  }, [list, display.order, display.done, display.empty, display.filters, locale]);
  const shown = useMemo(() => filterTasks(list?.tasks ?? [], display.filters), [list, display.filters]);
  const freeFields = TASK_FILTER_FIELDS.filter((field) => !display.filters.some((filter) => filter.field === field));
  const field = filtering && freeFields.includes(filtering) ? filtering : freeFields[0];
  const valueWords = (filter: Pick<TaskFilter, 'field' | 'value'>, label?: string): string => {
    if (filter.value === '') return t(`tasks.filter.none.${filter.field}` as Key);
    if (filter.field === 'priority') return t(`tasks.priority.${filter.value}` as Key);
    if (filter.field === 'folder') return label || list?.tasks.find((task) => task.folder?.id === filter.value)?.folder?.name || t('tasks.filter.gone');
    return filter.value;
  };
  const setFilter = (at: TaskFilterField, next: Partial<TaskFilter> | null) => show({ filters: next === null ? display.filters.filter((filter) => filter.field !== at) : display.filters.map((filter) => (filter.field === at ? { ...filter, ...next } : filter)) });
  const doneCount = shown.filter((task) => task.status === 'feito').length;
  const open = (task: SiteTask, from: HTMLElement) => { setOpener(from); setOpenId(task.id); };
  const opened = openId === null ? undefined : list?.tasks.find((task) => task.id === openId);

  return (
    <section className="oa-tasks" data-testid="tasks-view" aria-label={t('tasks.tab')}>
      <form className="oa-task-ask" onSubmit={ask}>
        <input value={title} aria-label={t('tasks.ask')} placeholder={t('tasks.ask')} maxLength={SITE_TASK_TITLE_MAX} data-testid="task-ask" onChange={(event) => setTitle(event.target.value)} />
        <button type="submit" className="oa-btn" data-primary="true" disabled={busy || !title.trim()}>{t('tasks.ask.send')}</button>
      </form>
      {error && <p className="oa-field-error" role="alert">{error}</p>}
      {list === null && !error && <p className="oa-task-empty" role="status">{t('tasks.loading')}</p>}
      <div className="oa-task-bar">
        <div className="oa-task-views" role="group" aria-label={t('tasks.view')}>
          {TASK_VIEWS.map((view) => (
            <button key={view} type="button" data-testid={`task-view-${view}`} aria-pressed={display.view === view} onClick={() => show({ view })}>{t(`tasks.view.${view}` as Key)}</button>
          ))}
        </div>
        <span className="oa-task-bar-end">
          <button type="button" className="oa-btn" data-testid="task-filter" aria-expanded={filterOpen} aria-controls="oa-task-filter" disabled={freeFields.length === 0} onClick={() => setFilterOpen((before) => !before)}>{display.filters.length ? t('tasks.filter.count', { count: String(display.filters.length) }) : t('tasks.filter')}</button>
          <button type="button" className="oa-btn" data-testid="task-display" aria-expanded={panel} aria-controls="oa-task-display" onClick={() => setPanel((before) => !before)}>{t('tasks.display')}</button>
        </span>
      </div>
      {filterOpen && field && (
        <div id="oa-task-filter" className="oa-task-filter-add" data-testid="task-filter-add">
          <select value={field} aria-label={t('tasks.filter.field')} data-testid="task-filter-field" onChange={(event) => setFiltering(event.target.value as TaskFilterField)}>
            {freeFields.map((one) => <option key={one} value={one}>{t(`tasks.filter.field.${one}` as Key)}</option>)}
          </select>
          <span>{t('tasks.filter.is')}</span>
          <select value="choose" aria-label={t('tasks.filter.value')} data-testid="task-filter-value" onChange={(event) => { show({ filters: [...display.filters, { field, not: false, value: event.target.value }] }); setFiltering(''); setFilterOpen(false); }}>
            <option value="choose" disabled>{t('tasks.filter.choose')}</option>
            {taskFilterValues((list?.tasks ?? []).filter((task) => display.done || task.status !== 'feito'), field).map((one) => <option key={one.value} value={one.value}>{`${valueWords({ field, value: one.value }, one.label)} (${one.count})`}</option>)}
          </select>
        </div>
      )}
      {display.filters.length > 0 && (
        <div className="oa-task-filters" data-testid="task-filters">
          {display.filters.map((filter) => (
            <span key={filter.field} className="oa-task-filter" role="group" aria-label={t(`tasks.filter.field.${filter.field}` as Key)} data-testid={`task-filter-${filter.field}`}>
              <span>{t(`tasks.filter.field.${filter.field}` as Key)}</span>
              <button type="button" title={t('tasks.filter.flip')} onClick={() => setFilter(filter.field, { not: !filter.not })}>{t(filter.not ? 'tasks.filter.isnot' : 'tasks.filter.is')}</button>
              <span>{valueWords(filter)}</span>
              <button type="button" aria-label={t('tasks.filter.remove', { field: t(`tasks.filter.field.${filter.field}` as Key) })} onClick={() => setFilter(filter.field, null)}>✕</button>
            </span>
          ))}
          <button type="button" className="oa-link" data-testid="task-filter-clear" onClick={() => show({ filters: [] })}>{t('tasks.filter.clear')}</button>
        </div>
      )}
      {list !== null && display.filters.length > 0 && shown.length === 0 && <p className="oa-task-empty" role="status">{t('tasks.filter.nothing')}</p>}
      {panel && (
        <section id="oa-task-display" className="oa-task-display" data-testid="task-display-panel" aria-label={t('tasks.display')}>
          <label className="oa-task-display-row"><span>{t('tasks.display.order')}</span>
            <select value={display.order} data-testid="task-order" onChange={(event) => show({ order: event.target.value as TaskOrder })}>
              {TASK_ORDERS.map((order) => <option key={order} value={order}>{t(`tasks.display.order.${order}` as Key)}</option>)}
            </select>
          </label>
          {(['done', 'empty'] as const).map((key) => (
            <div key={key} className="oa-task-display-row"><span id={`oa-task-display-${key}`}>{t(`tasks.display.${key}` as Key)}</span>
              <button type="button" role="switch" className="oa-task-switch" data-testid={`task-show-${key}`} aria-checked={display[key]} aria-labelledby={`oa-task-display-${key}`} onClick={() => show({ [key]: !display[key] })}><i /></button>
            </div>
          ))}
          <p>{t('tasks.display.marks')}</p>
          <div className="oa-task-marks">
            {TASK_MARKS.map((mark) => (
              <button key={mark} type="button" data-testid={`task-mark-${mark}`} aria-pressed={marks(mark)} onClick={() => show({ hide: marks(mark) ? [...display.hide, mark] : display.hide.filter((one) => one !== mark) })}>{t(`tasks.display.mark.${mark}` as Key)}</button>
            ))}
          </div>
        </section>
      )}
      {list !== null && display.view === 'list' && groups.map(({ status, tasks }) => (
        <section key={status} className="oa-task-group" data-status={status}>
          <h2><StatusMark status={status} />{t(`tasks.status.${status}` as Key)}<span>{tasks.length}</span></h2>
          {tasks.length === 0 ? <p className="oa-task-empty">{t('tasks.empty')}</p> : (
            <ul>
              {tasks.map((task) => (
                <li key={task.id}>
                  <button type="button" className="oa-task-row" data-testid="task-row" onClick={(event) => open(task, event.currentTarget)}>
                    {marks('priority') && <PriorityMark {...(task.priority ? { priority: task.priority } : {})} t={t} />}
                    {marks('status') && <StatusMark status={task.status} />}
                    <span className="oa-task-title">{task.title}</span>
                    {task.status === 'voce' && <span className="oa-task-chip" data-wait="true">{t(`tasks.reason.${task.reason ?? 'conferir'}` as Key)}</span>}
                    {marks('due') && task.due_on && task.status !== 'feito' && <span className="oa-task-due">{t('tasks.due', { day: dayWords(task.due_on, t) })}</span>}
                    {marks('folder') && task.folder && <span className="oa-task-chip">{task.folder.name}</span>}
                    {marks('when') && <span className="oa-task-when">{since(task.updated_at, now, t)}</span>}
                    {marks('holder') && <span className="oa-task-holder" data-none={holderName(task) ? undefined : 'true'}>{holderName(task) || t('tasks.holder.none')}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
      {list !== null && display.view === 'board' && (
        <div className="oa-task-board" data-testid="task-board">
          {groups.map(({ status, tasks }) => (
            <section key={status} className="oa-task-column" data-status={status} aria-label={t(`tasks.status.${status}` as Key)}>
              <h2><StatusMark status={status} />{t(`tasks.status.${status}` as Key)}<span>{tasks.length}</span></h2>
              <ul>
                {tasks.length === 0 && <li className="oa-task-empty">{t('tasks.empty')}</li>}
                {tasks.map((task) => (
                  <li key={task.id}>
                    <button type="button" className="oa-task-card" data-testid="task-card" onClick={(event) => open(task, event.currentTarget)}>
                      {(marks('priority') || marks('status')) && (
                        <span className="oa-task-card-line">
                          {marks('priority') ? <PriorityMark {...(task.priority ? { priority: task.priority } : {})} t={t} /> : <span />}
                          {marks('status') && <StatusMark status={task.status} />}
                        </span>
                      )}
                      <span className="oa-task-card-title">{task.title}</span>
                      {(task.status === 'voce' || (marks('folder') && task.folder)) && (
                        <span className="oa-task-card-chips">
                          {task.status === 'voce' && <span className="oa-task-chip" data-wait="true">{t(`tasks.reason.${task.reason ?? 'conferir'}` as Key)}</span>}
                          {marks('folder') && task.folder && <span className="oa-task-chip">{task.folder.name}</span>}
                        </span>
                      )}
                      <span className="oa-task-card-line">
                        <span className="oa-task-due">{marks('due') && task.due_on && task.status !== 'feito' ? t('tasks.due', { day: dayWords(task.due_on, t) }) : marks('when') ? since(task.updated_at, now, t) : ''}</span>
                        {marks('holder') && <span className="oa-task-holder" data-none={holderName(task) ? undefined : 'true'}>{holderName(task) || t('tasks.holder.none')}</span>}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
      {list !== null && !display.done && doneCount > 0 && (
        <p className="oa-task-more"><button type="button" className="oa-link" data-testid="task-show-done-link" onClick={() => show({ done: true })}>{t(doneCount === 1 ? 'tasks.done.show.one' : 'tasks.done.show', { count: String(doneCount) })}</button></p>
      )}
      {opened && <TaskDialog key={opened.id} task={opened} api={api} onChange={put} onClose={() => setOpenId(null)} returnFocus={opener} />}
    </section>
  );
}
