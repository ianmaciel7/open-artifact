/**
 * The Dev panel's "Tarefas": the artifact's tasks (`GET` and `POST /api/frame/tasks`), at the top of its Andamento tab.
 * What is not done yet is listed, what is done is folded under it; a task opens to its history, a field to comment on it
 * and the button that finishes or reopens it. Nothing here writes a history: the server does, with each change.
 *
 * The part keeps its own element for as long as the panel lives, so what is typed, what is open and what has the focus
 * stay while the rest of the tab is drawn again.
 *
 * Loaded by shell.ts the first time that tab is shown (`/dev-tasks.js`, the shell's own origin). A plain script: nothing
 * is imported but types.
 */

import type { Task, TaskChange, TaskEvent, TaskList, TaskState, TaskSummary, TaskWho } from '@openartifactsai/protocol';

/** What the part needs of the panel it is in. */
export interface DevTasksPanel {
  /** The address of one of the server's calls. */
  api(name: string): string;
  /** What has the focus in the document the panel is in. */
  active(): Element | null;
  /** A time, said as the panel says them. */
  time(ms: number): HTMLElement;
}

export interface DevTasks {
  readonly element: HTMLElement;
  /** Reads the tasks and draws them. */
  load(): Promise<void>;
}

(() => {
  'use strict';
  const register = (window as unknown as { __openArtifactsDevTasks?: (make: (panel: DevTasksPanel) => DevTasks) => void }).__openArtifactsDevTasks;
  if (typeof register !== 'function') return;

  /** What the server answers a read of the list with: whether this viewer may change them too. */
  type Listed = TaskList & { can_write?: boolean };

  const STATE: Record<TaskState, string> = { aberta: 'Aberta', fazendo: 'Fazendo', feita: 'Feita' };
  const VIA: Record<TaskWho['via'], string> = { site: 'pelo site', link: 'pelo computador ligado ao site', computer: 'neste computador' };
  /** The server's limits (`frame/tasks.ts`). */
  const TITLE_MAX = 200;
  const TEXT_MAX = 4000;

  const commentsOf = (n: number): string => (n === 1 ? '1 comentário' : `${n} comentários`);

  /** Who acted, as the server knows it. The panel is the owner's, so the owner is "Você". */
  function whoText(who: TaskWho): string {
    if (who.kind === 'owner') return 'Você';
    if (who.kind === 'viewer') return who.name || 'Outra pessoa';
    return `${who.name || 'Agente'}${who.user ? `, de ${who.user}` : ''}`;
  }

  /** What one entry of the history did, in words. */
  function eventText(event: TaskEvent): string {
    if (event.type === 'created') return 'abriu a tarefa';
    if (event.type === 'comment') return 'comentou';
    const [from, to] = [event.before?.state, event.after?.state];
    const step = from && to ? ` (de ${STATE[from]} para ${STATE[to]})` : '';
    return `${to === 'feita' ? 'concluiu' : to === 'aberta' ? 'reabriu' : 'começou'}${step}`;
  }

  function devTasks(panel: DevTasksPanel): DevTasks {
    const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
      const made = document.createElement(tag);
      if (className) made.className = className;
      if (text !== undefined) made.textContent = text;
      return made;
    };
    const button = (key: string, className: string, text: string, press: () => void): HTMLButtonElement => {
      const made = el('button', className, text);
      made.type = 'button';
      made.dataset.key = key;
      made.addEventListener('click', press);
      return made;
    };

    const element = el('section', 'dev-group dev-tasks');
    const title = el('h3', '', 'Tarefas');
    title.id = 'devTasksTitle';
    element.setAttribute('aria-labelledby', title.id);
    const head = el('div', 'dev-tasks-head');
    const said = el('p', 'dev-said');
    said.setAttribute('role', 'status');
    const lists = el('div', '');

    let list: Listed | null = null;
    let failed = false;
    let read = 0;
    let adding = false;
    let showDone = false;
    let busy = false;
    let titleEdit = 0;
    let pendingFocus: { key: string; from: string } | null = null;
    const open = new Set<string>();
    const whole = new Map<string, Task>();
    const drafts = new Map<string, string>();
    const draftEdits = new Map<string, number>();

    const activeKey = (): string | undefined => {
      const at = panel.active() as HTMLElement | null;
      return at && element.contains(at) ? at.dataset.key : undefined;
    };

    // The new task's form: made once, so what is typed stays.
    const form = el('form', 'dev-answer dev-tasks-new');
    const field = el('input', '');
    field.type = 'text';
    field.maxLength = TITLE_MAX;
    field.placeholder = 'O que precisa ser feito?';
    field.setAttribute('aria-label', 'Título da nova tarefa');
    field.dataset.key = 'new-title';
    field.addEventListener('input', () => {
      titleEdit += 1;
    });
    const make = el('button', 'dev-send', 'Criar');
    make.type = 'submit';
    make.dataset.key = 'new-submit';
    form.append(field, make);
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      if (!field.value.trim()) {
        said.textContent = 'Escreva o título da tarefa.';
        return field.focus();
      }
      const sentTitle = field.value;
      const sentEdit = titleEdit;
      void send({ op: 'create', title: sentTitle }, (task) => {
        const unchanged = titleEdit === sentEdit && field.value === sentTitle;
        if (unchanged) {
          field.value = '';
          adding = false;
        }
        open.add(task.id);
        return [`${task.id} criada.`, unchanged ? `open:${task.id}` : undefined];
      });
    });
    const add = button('new', 'dev-toggle', 'Nova tarefa', () => {
      pendingFocus = null;
      adding = !adding;
      draw();
      if (adding) field.focus();
    });
    head.append(title, add);
    element.append(head, form, said, lists);

    async function ask<T>(name: string, body?: unknown): Promise<T | { status: number; message?: string }> {
      try {
        const r = await fetch(panel.api(name), {
          credentials: 'same-origin',
          ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
        });
        const out = (await r.json().catch(() => null)) as T | null;
        return r.ok && out ? out : { status: r.status };
      } catch {
        return { status: 0 };
      }
    }

    /** Sends one change. `done` says what became of it and which control takes the focus if focus stayed put. */
    async function send(body: Record<string, unknown>, done: (task: Task) => [string, string | undefined]): Promise<void> {
      if (busy) return;
      const origin = activeKey();
      busy = true;
      element.setAttribute('aria-busy', 'true');
      said.textContent = '';
      const out = await ask<TaskChange>('tasks', body);
      busy = false;
      element.removeAttribute('aria-busy');
      if (!('task' in out)) {
        said.textContent = out.status === 403 ? 'Você não pode mudar as tarefas daqui.' : 'Não deu para salvar. O que você escreveu continua aqui: tente de novo.';
        return;
      }
      whole.set(out.task.id, out.task);
      const [text, key] = done(out.task);
      said.textContent = text;
      pendingFocus = key && origin && activeKey() === origin ? { key, from: origin } : null;
      await load();
    }

    async function load(focus?: string): Promise<void> {
      if (focus) {
        const origin = activeKey();
        pendingFocus = origin ? { key: focus, from: origin } : null;
      }
      const n = ++read;
      const out = await ask<Listed>('tasks?all=1');
      if (n !== read) return;
      if (!('tasks' in out)) {
        // Not this viewer's, or a server that keeps none: the tab is as it was without them.
        element.hidden = out.status === 403 || out.status === 404;
        failed = true;
        return draw(true);
      }
      const ids = [...open].filter((id) => out.tasks.some((task) => task.id === id));
      const opened = await Promise.all(ids.map((id) => ask<{ task: Task }>(`tasks?task=${encodeURIComponent(id)}`)));
      if (n !== read) return;
      for (const one of opened) if ('task' in one) whole.set(one.task.id, one.task);
      element.hidden = false;
      failed = false;
      list = out;
      draw(true);
    }

    /** One entry of a task's history. */
    function entry(event: TaskEvent): HTMLElement {
      const row = el('li', `dev-task-event${event.text ? ' dev-reply' : ''}`);
      const line = el('p', 'dev-meta');
      const who = el('b', '', whoText(event.who));
      line.append(who, ` ${eventText(event)} · `, panel.time(Date.parse(event.at)));
      if (event.who.kind === 'agent') line.append(` · ${VIA[event.who.via]}`);
      // Its own word, apart from what the server knows.
      if (event.who.declared) line.append(` · diz ser “${event.who.declared}”`);
      row.append(line);
      if (event.text) row.append(el('p', 'dev-detail', event.text));
      return row;
    }

    function details(task: TaskSummary, writes: boolean): HTMLElement {
      const box = el('div', 'dev-task-open');
      const full = whole.get(task.id);
      if (!full) {
        box.append(el('p', 'dev-none', 'Não foi possível carregar o histórico desta tarefa.'));
        return box;
      }
      const events = el('ol', 'dev-task-history');
      events.setAttribute('aria-label', `Histórico de ${task.id}`);
      events.append(...full.history.map(entry));
      box.append(events);
      if (!writes) return box;
      const text = el('textarea', '');
      text.rows = 2;
      text.maxLength = TEXT_MAX;
      text.placeholder = 'Escreva um comentário';
      text.setAttribute('aria-label', `Comentário em ${task.id}`);
      text.dataset.key = `text:${task.id}`;
      text.value = drafts.get(task.id) ?? '';
      text.addEventListener('input', () => {
        drafts.set(task.id, text.value);
        draftEdits.set(task.id, (draftEdits.get(task.id) ?? 0) + 1);
      });
      const became = (word: string, sentText: string, sentEdit: number): ((t: Task) => [string, string | undefined]) => (t) => {
        const unchanged = (draftEdits.get(t.id) ?? 0) === sentEdit && (drafts.get(t.id) ?? '') === sentText;
        if (unchanged) drafts.delete(t.id);
        const nextFocus = !unchanged && word === 'comentada' ? undefined : word === 'comentada' ? `text:${t.id}` : `open:${t.id}`;
        return [`${t.id} ${word}.`, nextFocus];
      };
      const comment = (): void => {
        if (text.value.trim()) {
          const sentText = text.value;
          const sentEdit = draftEdits.get(task.id) ?? 0;
          void send({ op: 'comment', task: task.id, text: sentText }, became('comentada', sentText, sentEdit));
        } else {
          text.focus();
        }
      };
      text.addEventListener('keydown', (ev) => {
        // As in the rest of the panel: Enter alone is a new line; with Ctrl or ⌘ it sends.
        if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey) && !ev.isComposing) {
          ev.preventDefault();
          comment();
        }
      });
      const done = task.state === 'feita';
      const turn = button(`turn:${task.id}`, '', done ? 'Reabrir' : 'Concluir', () => {
        const sentText = text.value;
        const sentEdit = draftEdits.get(task.id) ?? 0;
        void send({ op: done ? 'reopen' : 'finish', task: task.id, ...(sentText.trim() ? { text: sentText } : {}) }, became(done ? 'reaberta' : 'concluída', sentText, sentEdit));
      });
      turn.setAttribute('aria-label', `${done ? 'Reabrir' : 'Concluir'} ${task.id}: ${task.title}`);
      const row = el('div', 'dev-compose-row');
      row.append(button(`say:${task.id}`, '', 'Comentar', comment), turn);
      box.append(text, row);
      return box;
    }

    function card(task: TaskSummary, writes: boolean): HTMLElement {
      const row = el('li', 'dev-card dev-task');
      const shown = open.has(task.id);
      const name = el('h4', '');
      const fold = button(`open:${task.id}`, 'dev-fold', '', () => {
        if (open.delete(task.id)) return draw(false, `open:${task.id}`);
        open.add(task.id);
        void ask<{ task: Task }>(`tasks?task=${encodeURIComponent(task.id)}`).then((out) => {
          if ('task' in out) whole.set(out.task.id, out.task);
          draw();
        });
      });
      fold.setAttribute('aria-expanded', shown ? 'true' : 'false');
      const words = el('span', '');
      words.append(el('span', 'dev-task-id', task.id), ` ${task.title}`);
      fold.append(words);
      name.append(fold);
      const facts = el('p', 'dev-meta');
      const state = el('span', 'dev-task-state', STATE[task.state]);
      state.dataset.state = task.state;
      facts.append(state, ` · ${whoText(task.created_by)}${task.comments ? ` · ${commentsOf(task.comments)}` : ''} · `, panel.time(Date.parse(task.updated_at)));
      row.append(name, facts);
      if (shown) row.append(details(task, writes));
      return row;
    }

    /** Draws the part again; what had the focus takes it back (`directFocus`: that control does). */
    function draw(consumeFocus = false, directFocus?: string): void {
      const at = panel.active() as HTMLInputElement | HTMLTextAreaElement | null;
      const inside = !!at && element.contains(at);
      const atKey = inside ? at.dataset.key : undefined;
      let focus = directFocus;
      if (consumeFocus && pendingFocus) {
        const intent = pendingFocus;
        pendingFocus = null;
        if (!focus && inside && atKey === intent.from) focus = intent.key;
      } else if (pendingFocus && (!inside || atKey !== pendingFocus.from)) {
        pendingFocus = null;
      }
      const key = focus ?? atKey;
      const caret = inside && !focus && at.tagName === 'TEXTAREA' ? ([at.selectionStart ?? 0, at.selectionEnd ?? 0] as const) : null;

      const writes = list?.can_write === true;
      const going = (list?.counts.aberta ?? 0) + (list?.counts.fazendo ?? 0);
      const done = list?.counts.feita ?? 0;
      title.textContent = list ? `Tarefas (${going})` : 'Tarefas';
      add.hidden = !writes;
      add.setAttribute('aria-expanded', adding && writes ? 'true' : 'false');
      form.hidden = !adding || !writes;
      const parts: HTMLElement[] = [];
      if (failed) {
        const again = el('p', 'dev-none', 'Não foi possível carregar as tarefas. ');
        again.append(button('again', '', 'Tentar de novo', () => void load('new')));
        parts.push(again);
      }
      if (list) {
        const cards = (which: boolean): HTMLElement => {
          const ul = el('ul', 'dev-cards');
          ul.append(...list!.tasks.filter((task) => (task.state === 'feita') === which).map((task) => card(task, writes)));
          return ul;
        };
        if (going) parts.push(cards(false));
        else if (!failed) parts.push(el('p', 'dev-none', 'Nenhuma tarefa aberta.'));
        if (done) {
          const fold = button('done', 'dev-toggle', `Feitas (${done})`, () => {
            showDone = !showDone;
            draw();
          });
          fold.setAttribute('aria-expanded', showDone ? 'true' : 'false');
          parts.push(fold);
          if (showDone) parts.push(cards(true));
        }
        if (list.more) parts.push(el('p', 'dev-none', `Mostrando as ${list.tasks.length} mais recentes.`));
      }
      lists.replaceChildren(...parts);

      if (!key || !(inside || focus)) return;
      const again = [...element.querySelectorAll<HTMLElement>('[data-key]')].find((c) => c.dataset.key === key && !c.closest('[hidden]')) ?? (writes ? add : null);
      if (!again || again === panel.active()) return;
      again.focus({ preventScroll: true });
      if (caret && again instanceof HTMLTextAreaElement) again.setSelectionRange(...caret);
    }

    draw();
    return { element, load: () => load() };
  }

  register(devTasks);
})();
