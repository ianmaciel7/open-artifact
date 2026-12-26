/**
 * The owner's side of the site's tasks (#510, `tasks/tasks.ts`): the routes the home page's Tarefas tab uses.
 *
 * - `GET  /api/open-artifacts.tasks`: the person's tasks, what waits for them first, each with its history, and the
 *   counts of the line on top. `?tz=<minutes east of UTC>` says where their day begins.
 * - `GET  /api/open-artifacts.tasks.read?id=`: one task with its history (the list leaves a closed one's out).
 * - `POST /api/open-artifacts.tasks.create`: `{title, detail?, folder_id?}`: a request, queued.
 * - `POST /api/open-artifacts.tasks.act`: `{id, action, text?, etag?}`: Pode fazer (`approve`), Não (`refuse`), Parar
 *   (`stop`), Conferi (`check`), Não ficou bom (`send_back`), Reabrir (`reopen`), or a comment.
 *
 * Who: a signed-in person in their browser, for their own tasks only. An agent's token is refused on every route of the
 * app origin before these run (`createAppHandler`), so no agent approves, checks or stops a task; a task of someone
 * else is answered as one that does not exist.
 */

import { SITE_TASK_OWNER_ACTIONS, SITE_TASK_ROUTES, type SiteTaskActRequest, type SiteTaskCreateRequest, type SiteTaskList } from '@openartifactsai/protocol';
import { httpError, json, readJson, type Router } from '../http.ts';
import { SiteTasks } from '../tasks/tasks.ts';
import type { AppCtx } from './services.ts';
import { signedIn } from './views.ts';

const noStore = { headers: { 'cache-control': 'no-store' } };
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** A request's JSON object, or a 400. */
async function bodyOf<T>(request: Request): Promise<T> {
  const body = await readJson<unknown>(request);
  if (!isRecord(body)) throw httpError('invalid_argument', 'The body is a JSON object.', { status: 400 });
  return body as T;
}

/** `?tz`: minutes east of UTC, within a day; anything else counts the day in UTC. */
function offsetOf(value: string | null): number {
  const minutes = value !== null && /^-?\d{1,4}$/.test(value) ? Number(value) : 0;
  return Math.abs(minutes) <= 14 * 60 ? minutes : 0;
}

export function taskRoutes(router: Router<AppCtx>): void {
  router.get(SITE_TASK_ROUTES.list, async (request, ctx) => {
    const { person } = await signedIn(request, ctx);
    const tasks = new SiteTasks(ctx);
    const asker = { kind: 'owner', person } as const;
    const listed = await tasks.list(asker, { utcOffsetMinutes: offsetOf(new URL(request.url).searchParams.get('tz')) });
    // The page opens a task without another request: the histories come with the list (a person's open tasks are few).
    const answer: SiteTaskList = { counts: listed.counts, tasks: await Promise.all(listed.tasks.map((task) => (task.status === 'feito' ? task : tasks.read(asker, task.id)))) };
    return json(answer, noStore);
  });

  router.post(SITE_TASK_ROUTES.create, async (request, ctx) => {
    const { person } = await signedIn(request, ctx);
    const body = await bodyOf<SiteTaskCreateRequest>(request);
    const { task } = await new SiteTasks(ctx).create({ kind: 'owner', person }, { title: body.title, detail: body.detail, folderId: body.folder_id, priority: body.priority, dueOn: body.due_on });
    return json(task, noStore);
  });

  router.post(SITE_TASK_ROUTES.act, async (request, ctx) => {
    const { person } = await signedIn(request, ctx);
    const body = await bodyOf<SiteTaskActRequest>(request);
    if (!(SITE_TASK_OWNER_ACTIONS as readonly unknown[]).includes(body.action)) {
      throw httpError('invalid_argument', `action is one of ${SITE_TASK_OWNER_ACTIONS.join(', ')}.`, { status: 400 });
    }
    return json(await new SiteTasks(ctx).ownerAct(person, { ...body, dueOn: body.due_on }), noStore);
  });

  // One closed task with its history, which the list leaves out.
  router.get(SITE_TASK_ROUTES.read, async (request, ctx) => {
    const { person } = await signedIn(request, ctx);
    return json(await new SiteTasks(ctx).read({ kind: 'owner', person }, new URL(request.url).searchParams.get('id')), noStore);
  });
}
