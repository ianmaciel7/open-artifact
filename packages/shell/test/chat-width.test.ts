/** How wide the Chat pane is (`shell/chat-width.ts`): as the Dev panel is, since the two stand in the same place. */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { CHAT_WIDTH, chatChosen, chatFit, chatMaxWidth, chatWidthByKey, keepChatWidth, keptChatWidth } from '../src/shell/chat-width.ts';

describe('the Chat pane’s width', () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = (value: unknown): void => void Object.defineProperty(globalThis, 'localStorage', { value, configurable: true });
  afterEach(() => (had ? Object.defineProperty(globalThis, 'localStorage', had) : Reflect.deleteProperty(globalThis, 'localStorage')));

  it('has the Dev panel’s numbers: that script takes no imports, so they are written twice', () => {
    const shell = readFileSync(join(import.meta.dirname, '../../server-sdk/src/frame/client/shell.ts'), 'utf8');
    const numbers = /const DEV_WIDTH = \{([^}]*)\}/.exec(shell)?.[1] ?? '';
    assert.deepEqual(Object.fromEntries([...numbers.matchAll(/(\w+): ([\d.]+)/g)].map((m) => [m[1], Number(m[2])])), CHAT_WIDTH);
  });

  it('keeps to its limits, and to its share of the window', () => {
    assert.equal(chatFit(420, 1280), 420);
    assert.equal(chatFit(100, 1280), 320);
    assert.equal(chatFit(5000, 1280), 768);
    assert.equal(chatFit(5000, 4000), 1200);
    assert.equal(chatMaxWidth(400), 320, 'never less than the least');
  });

  it('a width chosen in a larger window stays chosen when the smaller one is at its most', () => {
    assert.equal(chatChosen(2000, 1000, 1280), 1000);
    assert.equal(chatChosen(700, 1000, 1280), 700);
    assert.equal(chatChosen(2000, 420, 1280), 768);
  });

  it('the arrows move the edge, Home and End go to the limits, and any other key is not the edge’s', () => {
    assert.deepEqual(['ArrowLeft', 'ArrowRight', 'Home', 'End', 'a'].map((key) => chatWidthByKey(key, 420, 1280)), [444, 396, 320, 768, null]);
  });

  it('is kept for each artifact; what is not a width it could have, or no storage, is the width it starts with', () => {
    const kept = new Map<string, string>();
    storage({ getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) });
    keepChatWidth('a', 512);
    assert.equal(keptChatWidth('a'), 512);
    assert.equal(keptChatWidth('b'), 420);
    for (const bad of ['12', '99999', '"512"', '{', 'null']) {
      kept.set('open-artifacts.chat-panel.a', bad);
      assert.equal(keptChatWidth('a'), 420, bad);
    }
    storage({ getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } });
    keepChatWidth('a', 512);
    assert.equal(keptChatWidth('a'), 420);
  });
});
