/**
 * The Dev panel's task list (`src/frame/client/dev-tasks.ts`) run straight from source (types stripped, as the server
 * sends it) with a minimal fake DOM and deferred `fetch`, covering the draft and focus races:
 *
 * - Typing a second title or comment while a POST is in flight — or editing away and back to the same text (ABA) —
 *   never clears the newer draft or closes the new-task form.
 * - Focus intent moves focus only when the latest read completes and the control that sent the change is still active;
 *   a concurrent `load()` from an event never drops the intent, and moving to another task or outside never pulls focus back.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import vm from 'node:vm';
import type { Task, TaskList, TaskSummary } from '@openartifactsai/protocol';
import type { DevTasks, DevTasksPanel } from '../src/frame/client/dev-tasks.ts';

const SCRIPT = stripTypeScriptTypes(readFileSync(join(import.meta.dirname, '..', 'src', 'frame', 'client', 'dev-tasks.ts'), 'utf8'), { mode: 'strip' });

type Listener = (ev: { key?: string; ctrlKey?: boolean; metaKey?: boolean; isComposing?: boolean; preventDefault(): void }) => void;

class FakeElement {
  readonly tagName: string;
  className = '';
  id = '';
  type = '';
  value = '';
  placeholder = '';
  maxLength = 0;
  rows = 0;
  hidden = false;
  selectionStart = 0;
  selectionEnd = 0;
  textContent = '';
  readonly dataset: Record<string, string> = {};
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Listener[]>();
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  private readonly doc: FakeDocument;

  constructor(doc: FakeDocument, tag: string) {
    this.doc = doc;
    this.tagName = tag.toUpperCase();
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }
  addEventListener(name: string, fn: Listener): void {
    const list = this.listeners.get(name) ?? [];
    list.push(fn);
    this.listeners.set(name, list);
  }
  dispatch(name: string, extra: Partial<Parameters<Listener>[0]> = {}): void {
    const ev = { preventDefault() {}, ...extra };
    for (const fn of this.listeners.get(name) ?? []) fn(ev);
  }
  append(...items: (FakeElement | string)[]): void {
    for (const item of items) {
      if (typeof item === 'string') {
        this.textContent += item;
      } else {
        item.parent = this;
        this.children.push(item);
      }
    }
  }
  replaceChildren(...items: (FakeElement | string)[]): void {
    for (const child of this.children) child.parent = null;
    this.children = [];
    this.textContent = '';
    this.append(...items);
  }
  contains(node: FakeElement | null): boolean {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parent;
    }
    return false;
  }
  closest(selector: string): FakeElement | null {
    if (selector !== '[hidden]') return null;
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur.hidden) return cur;
      cur = cur.parent;
    }
    return null;
  }
  querySelectorAll(selector: string): FakeElement[] {
    if (selector !== '[data-key]') return [];
    const out: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      for (const child of node.children) {
        if (child.dataset.key !== undefined) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  focus(): void {
    this.doc.activeElement = this;
  }
  setSelectionRange(start: number, end: number): void {
    this.selectionStart = start;
    this.selectionEnd = end;
  }
}

class FakeDocument {
  activeElement: FakeElement | null = null;
  createElement(tag: string): FakeElement {
    return new FakeElement(this, tag);
  }
}

interface DeferredFetch {
  url: string;
  body: Record<string, unknown> | undefined;
  resolve(data: unknown, status?: number): void;
}

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function makeTask(id: string, title: string, state: Task['state'] = 'aberta', comments = 0): Task {
  const who = { kind: 'owner' as const, name: 'Ada', via: 'computer' as const };
  const at = '2026-12-25T00:00:00.000Z';
  return {
    id,
    title,
    state,
    created_by: who,
    created_at: at,
    updated_at: at,
    comments,
    history: [{ at, who, type: 'created', before: null, after: { title, state: 'aberta' } }],
  };
}

function listOf(tasks: Task[]): TaskList & { can_write: boolean } {
  const counts = { aberta: 0, fazendo: 0, feita: 0 };
  const summaries: TaskSummary[] = tasks.map(({ history: _h, ...summary }) => {
    counts[summary.state]++;
    return summary;
  });
  return { tasks: summaries, counts, can_write: true };
}

function setup(initial: Task[]) {
  const doc = new FakeDocument();
  const pending: DeferredFetch[] = [];
  const state = new Map<string, Task>(initial.map((t) => [t.id, t]));
  const outside = doc.createElement('button');
  outside.dataset.key = 'outside';

  let make: ((panel: DevTasksPanel) => DevTasks) | undefined;
  const win = {
    __openArtifactsDevTasks: (fn: (panel: DevTasksPanel) => DevTasks) => {
      make = fn;
    },
  };
  const fetchImpl = (url: string, init?: { body?: string }) =>
    new Promise((resolve) => {
      pending.push({
        url,
        body: init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined,
        resolve: (data: unknown, status = 200) => resolve({ ok: status >= 200 && status < 300, status, json: async () => data }),
      });
    });

  vm.runInNewContext(SCRIPT, {
    window: win,
    document: doc,
    fetch: fetchImpl,
    HTMLTextAreaElement: FakeElement,
    HTMLInputElement: FakeElement,
    HTMLElement: FakeElement,
  });

  assert.ok(make, 'script registered factory');
  const part = make({
    api: (name) => `/api/frame/${name}`,
    active: () => doc.activeElement as unknown as Element | null,
    time: () => doc.createElement('time') as unknown as HTMLElement,
  });
  const root = part.element as unknown as FakeElement;
  const byKey = (key: string): FakeElement => {
    const found = root.querySelectorAll('[data-key]').find((el) => el.dataset.key === key);
    assert.ok(found, `missing control with data-key=${key}`);
    return found;
  };
  const maybeByKey = (key: string): FakeElement | undefined => root.querySelectorAll('[data-key]').find((el) => el.dataset.key === key);
  const formOf = (): FakeElement => root.children.find((el) => el.tagName === 'FORM')!;
  const resolveAllGets = async (): Promise<void> => {
    for (let i = 0; i < 6; i++) {
      const gets = pending.filter((req) => req.body === undefined);
      if (!gets.length) break;
      for (const req of gets) {
        pending.splice(pending.indexOf(req), 1);
        const match = /task=([^&]+)/.exec(req.url);
        if (match) {
          const task = state.get(decodeURIComponent(match[1]!));
          req.resolve(task ? { task } : { error: 'not_found' }, task ? 200 : 404);
        } else {
          req.resolve(listOf([...state.values()].reverse()));
        }
      }
      await flush();
    }
  };
  const typeIn = (el: FakeElement, value: string): void => {
    el.value = value;
    el.dispatch('input');
  };
  const takePost = (): DeferredFetch => {
    const idx = pending.findIndex((req) => req.body !== undefined);
    assert.ok(idx >= 0, 'expected pending POST');
    return pending.splice(idx, 1)[0]!;
  };

  return { doc, root, outside, state, pending, part, byKey, maybeByKey, formOf, resolveAllGets, typeIn, takePost };
}

describe('dev-tasks draft and focus races', () => {
  it('clears the title and focuses the new task when nothing changed and focus stayed put', async () => {
    const h = setup([makeTask('T-1', 'First')]);
    const loading = h.part.load();
    await h.resolveAllGets();
    await loading;

    h.byKey('new').dispatch('click');
    const field = h.byKey('new-title');
    field.focus();
    h.typeIn(field, 'Second');
    h.formOf().dispatch('submit');

    const post = h.takePost();
    assert.deepEqual(post.body, { op: 'create', title: 'Second' });
    const created = makeTask('T-2', 'Second');
    h.state.set(created.id, created);
    post.resolve({ task: created, changed: true });
    await flush();
    await h.resolveAllGets();

    assert.equal(field.value, '');
    assert.equal(h.formOf().hidden, true);
    assert.equal(h.doc.activeElement?.dataset.key, 'open:T-2');
  });

  it('keeps a second title typed while create is in flight, and keeps it on ABA edit', async () => {
    const h = setup([makeTask('T-1', 'First')]);
    const loading = h.part.load();
    await h.resolveAllGets();
    await loading;

    // Case 1: typed a different title while POST is pending
    h.byKey('new').dispatch('click');
    const field = h.byKey('new-title');
    field.focus();
    h.typeIn(field, 'Second');
    h.formOf().dispatch('submit');
    const post1 = h.takePost();
    h.typeIn(field, 'Third');
    const t2 = makeTask('T-2', 'Second');
    h.state.set(t2.id, t2);
    post1.resolve({ task: t2, changed: true });
    await flush();
    await h.resolveAllGets();
    assert.equal(field.value, 'Third');
    assert.equal(h.formOf().hidden, false);
    assert.equal(h.doc.activeElement?.dataset.key, 'new-title');

    // Case 2: ABA — edited away and back to exact submitted text before reply
    h.typeIn(field, 'Alpha');
    h.formOf().dispatch('submit');
    const post2 = h.takePost();
    h.typeIn(field, 'Beta');
    h.typeIn(field, 'Alpha');
    const t3 = makeTask('T-3', 'Alpha');
    h.state.set(t3.id, t3);
    post2.resolve({ task: t3, changed: true });
    await flush();
    await h.resolveAllGets();
    assert.equal(field.value, 'Alpha');
    assert.equal(h.formOf().hidden, false);
    assert.equal(h.doc.activeElement?.dataset.key, 'new-title');
  });

  it('preserves pending focus when a concurrent event load supersedes send’s follow-up GET', async () => {
    const h = setup([makeTask('T-1', 'First')]);
    const loading = h.part.load();
    await h.resolveAllGets();
    await loading;

    h.byKey('new').dispatch('click');
    const field = h.byKey('new-title');
    field.focus();
    h.typeIn(field, 'Second');
    h.formOf().dispatch('submit');

    const post = h.takePost();
    const t2 = makeTask('T-2', 'Second');
    h.state.set(t2.id, t2);
    post.resolve({ task: t2, changed: true });
    await flush();

    // First GET from send(), superseded by a concurrent event load() before it resolves.
    const firstGet = h.pending.shift()!;
    const secondLoad = h.part.load();
    const secondGet = h.pending.shift()!;
    firstGet.resolve(listOf([t2, h.state.get('T-1')!]));
    await flush();
    assert.notEqual(h.doc.activeElement?.dataset.key, 'open:T-2', 'stale read must not consume focus intent');

    secondGet.resolve(listOf([t2, h.state.get('T-1')!]));
    await flush();
    await h.resolveAllGets();
    await secondLoad;
    assert.equal(h.doc.activeElement?.dataset.key, 'open:T-2');
  });

  it('never clears a newer comment or ABA comment, and never pulls focus back from another task or outside', async () => {
    const h = setup([makeTask('T-1', 'First'), makeTask('T-2', 'Second')]);
    const loading = h.part.load();
    await h.resolveAllGets();
    await loading;

    h.byKey('open:T-1').dispatch('click');
    await h.resolveAllGets();
    h.byKey('open:T-2').dispatch('click');
    await h.resolveAllGets();

    // Comment on T-1, type more before reply.
    const t1Box = h.byKey('text:T-1');
    t1Box.focus();
    h.typeIn(t1Box, 'Primeiro');
    h.byKey('say:T-1').focus();
    h.byKey('say:T-1').dispatch('click');
    const post1 = h.takePost();
    assert.deepEqual(post1.body, { op: 'comment', task: 'T-1', text: 'Primeiro' });
    h.typeIn(t1Box, 'Primeiro e mais');
    post1.resolve({ task: h.state.get('T-1')!, changed: true });
    await flush();
    await h.resolveAllGets();
    assert.equal(h.byKey('text:T-1').value, 'Primeiro e mais');

    // ABA on T-1 comment + focus moved to T-2 before reply.
    const t1Again = h.byKey('text:T-1');
    t1Again.focus();
    h.byKey('say:T-1').focus();
    h.byKey('say:T-1').dispatch('click');
    const post2 = h.takePost();
    h.typeIn(t1Again, 'Other');
    h.typeIn(t1Again, 'Primeiro e mais');
    h.byKey('text:T-2').focus();
    post2.resolve({ task: h.state.get('T-1')!, changed: true });
    await flush();
    await h.resolveAllGets();
    assert.equal(h.byKey('text:T-1').value, 'Primeiro e mais');
    assert.equal(h.doc.activeElement?.dataset.key, 'text:T-2');

    // Moving focus outside the panel before reply also keeps focus outside.
    h.byKey('text:T-2').focus();
    h.typeIn(h.byKey('text:T-2'), 'Note');
    h.byKey('say:T-2').focus();
    h.byKey('say:T-2').dispatch('click');
    const post3 = h.takePost();
    h.outside.focus();
    post3.resolve({ task: h.state.get('T-2')!, changed: true });
    await flush();
    await h.resolveAllGets();
    assert.equal(h.byKey('text:T-2').value, '');
    assert.equal(h.doc.activeElement?.dataset.key, 'outside');
  });

  it('preserves a draft typed while finish is in flight', async () => {
    const h = setup([makeTask('T-1', 'First')]);
    const loading = h.part.load();
    await h.resolveAllGets();
    await loading;

    h.byKey('open:T-1').dispatch('click');
    await h.resolveAllGets();
    const box = h.byKey('text:T-1');
    h.byKey('turn:T-1').focus();
    h.byKey('turn:T-1').dispatch('click');
    const post = h.takePost();
    assert.deepEqual(post.body, { op: 'finish', task: 'T-1' });
    h.typeIn(box, 'Lembrei de um detalhe');
    const doneTask = makeTask('T-1', 'First', 'feita');
    h.state.set('T-1', doneTask);
    post.resolve({ task: doneTask, changed: true });
    await flush();
    await h.resolveAllGets();

    // Expand done tasks and confirm the draft survived.
    assert.equal(h.maybeByKey('text:T-1'), undefined);
    h.byKey('done').dispatch('click');
    assert.equal(h.byKey('text:T-1').value, 'Lembrei de um detalhe');
  });
});
