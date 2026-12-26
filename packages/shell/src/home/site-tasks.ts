/**
 * The site's task routes for the library page's Tasks tab (`TasksApi`): the signed-in person's own tasks, same origin,
 * with their cookie. A refused write that answers with the task as it is now throws an error whose `body.current` is
 * that task, which the page shows in place of the one it had.
 */
import type { TasksApi } from '@openartifactsai/library-page';
import { SITE_TASK_ROUTES, type SiteTask, type SiteTaskList } from '@openartifactsai/protocol';

async function call<T>(fetcher: typeof fetch, url: string, body?: unknown): Promise<T> {
  const response = await fetcher(url, {
    cache: 'no-store',
    ...(body !== undefined ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const out = (await response.json().catch(() => ({}))) as T & { message?: unknown };
  if (!response.ok) throw Object.assign(new Error(typeof out.message === 'string' && out.message ? out.message : `HTTP ${response.status}`), { body: out });
  return out;
}

export function siteTasks(fetcher: typeof fetch = (...args) => fetch(...args)): TasksApi {
  return {
    // The person's own day decides what "closed today" counts.
    list: () => call<SiteTaskList>(fetcher, `${SITE_TASK_ROUTES.list}?tz=${-new Date().getTimezoneOffset()}`),
    read: (id) => call<SiteTask>(fetcher, `${SITE_TASK_ROUTES.read}?id=${encodeURIComponent(id)}`),
    create: (request) => call<SiteTask>(fetcher, SITE_TASK_ROUTES.create, request),
    act: (request) => call<SiteTask>(fetcher, SITE_TASK_ROUTES.act, request),
  };
}
