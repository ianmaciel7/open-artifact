/**
 * A comment whose stored anchor cannot be read, through the comments service: its card opens and says so, the view
 * stays where it is, and it is not shown as a comment on the whole system.
 */
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { before, describe, it } from 'node:test';
import type { CommentThread } from '@openartifactsai/runtime';

const stub = new URL('./toast-stub.ts', import.meta.url).href;
registerHooks({ resolve: (specifier, context, next) => (specifier === '@openartifactsai/ui' ? { url: stub, shortCircuit: true } : next(specifier, context)) });

const thread = (anchor: string): CommentThread => ({ id: 't1', anchor, status: 'open', messages: [] }) as never;
const DAMAGED = '{"kind":"hologram","name":"ink"}';

describe('a comment whose place cannot be read', () => {
  let service: typeof import('../src/services/comments.ts');
  let view: typeof import('../src/state/view.ts');

  before(async () => {
    service = await import('../src/services/comments.ts');
    view = await import('../src/state/view.ts');
  });

  it('says so on its card; the whole system and an item say nothing', () => {
    const { systemComments } = service;
    const note = (anchor: string) => systemComments.stateNote(systemComments.stateOf(systemComments.anchorOf(thread(anchor))));
    assert.equal(note(DAMAGED), 'Where this comment was placed cannot be read.');
    assert.equal(note('{}'), null);
    assert.equal(note(''), null);
    assert.equal(note('{"kind":"style","name":"body"}'), null);
    assert.equal(systemComments.isWhole(thread(DAMAGED)), false);
    assert.equal(systemComments.isWhole(thread('{}')), true);
  });

  it('opens its card without moving the view', () => {
    view.useView.getState().go('typography', null);
    view.useView.getState().setFocus({ kind: 'style', name: 'body' });
    service.revealThread(thread(DAMAGED));
    assert.equal(service.useComments.getState().active, 't1');
    assert.deepEqual(service.useCommentScope.getState().scope, { kind: 'unavailable', raw: DAMAGED });
    assert.equal(view.useView.getState().section, 'typography');
    assert.deepEqual(view.useView.getState().focus, { kind: 'style', name: 'body' });
  });

  it('opens the card of a name no page address can hold', () => {
    const raw = '{"kind":"token","family":"color","name":"\\ud800"}';
    view.useView.getState().setFocus({ kind: 'style', name: 'body' });
    service.revealThread(thread(raw));
    assert.deepEqual(service.useCommentScope.getState().scope, { kind: 'unavailable', raw });
    assert.deepEqual(view.useView.getState().focus, { kind: 'style', name: 'body' });
  });

  it('gives way to the card of a comment on the whole system opened after it', () => {
    const whole = { ...thread('{}'), id: 't2' } as CommentThread;
    service.useComments.setState({ threads: [thread(DAMAGED), whole] });
    service.revealThread(thread(DAMAGED));
    service.systemComments.reveal(whole);
    assert.equal(service.useComments.getState().active, 't2');
    assert.equal(service.useCommentScope.getState().scope, undefined);
  });

  it('still goes to an item it can read', () => {
    service.revealThread(thread('{"kind":"component","name":"Button"}'));
    assert.equal(view.useView.getState().section, 'components');
    assert.deepEqual(view.useView.getState().focus, { kind: 'component', name: 'Button' });
  });
});
