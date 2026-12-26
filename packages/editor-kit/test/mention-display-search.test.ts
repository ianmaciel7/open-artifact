/** Unicode canonical equivalence for the displayed-name search in comments (#119). */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { applyMention, mentionOptions, nameMatches, typedMention } from '../src/collab/mentions.ts';

const person = (name: string, key: string) => ({ name, key, id: 'fixture-' + key });
const source = (query: string) => ({
  query, agentName: 'Codex', agentListed: true,
  people: [person('João Silva', 'joao-fixture'), person('Ana Paula', 'ana-fixture')],
  self: { name: 'Viewer fixture' },
});

it('matches a composed displayed name with a decomposed query', () => {
  const query = 'João'.normalize('NFD');
  assert.deepEqual(mentionOptions(source(query)).map(r => r.label), ['João Silva']);
});

it('matches a decomposed displayed name with a composed query and preserves its exact label and key', () => {
  const name = 'Érica'.normalize('NFD');
  assert.deepEqual(mentionOptions({ ...source('Éri'), people: [person(name, 'erica-fixture')] }),
    [{ kind: 'person', key: 'erica-fixture', label: name }]);
});

it('matches a canonically equivalent case-insensitive surname prefix', () => {
  assert.equal(nameMatches('Ana Ávila', 'A\u0301V'), true);
});

it('retains ordinary prefix search, accent distinctions, no-match and empty-query ordering', () => {
  const labels = (query: string) => mentionOptions(source(query)).map(r => r.label);
  assert.deepEqual(labels('Ana'), ['Ana Paula']);
  assert.deepEqual(labels('sil'), ['João Silva']);
  assert.deepEqual(labels('zzz'), []);
  assert.deepEqual(labels('Joao'), []);
  assert.deepEqual(labels(''), ['Codex', 'João Silva', 'Ana Paula']);
});

it('preserves the original label, text, caret and explicit key when choosing a person', () => {
  const text = 'Oi @Jo';
  const typed = typedMention(text, text.length)!;
  const option = mentionOptions(source('Jo'))[0]!;
  assert.deepEqual(applyMention(text, typed, option), { text: 'Oi @João Silva ', caret: 15, name: 'João Silva' });
  assert.equal(option.key, 'joao-fixture');
});
