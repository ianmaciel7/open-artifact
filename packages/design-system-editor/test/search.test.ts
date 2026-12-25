import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { listAssets, listComponents, listSections, normalizeSystemIndex, normalizeTokens, type AssetRecord } from '@openartifactsai/design-system-core';
import { SEARCH_LIMIT, pickHit, searchSystem, type Hit, type PickView } from '../src/lib/search.ts';
import type { SystemModel } from '../src/state/model.ts';
import { anchorId, focusTarget, type Focus, type SectionId } from '../src/state/view.ts';

/** The model the page derives from these files (as `deriveModel` does). */
function modelOf(files: Record<string, string>): SystemModel {
  const map = new Map(Object.entries(files));
  const index = normalizeSystemIndex(JSON.parse(map.get('design-system.json') ?? '{}'));
  const raw = JSON.parse(map.get('tokens.json') ?? '{}');
  const { tokens, notes } = normalizeTokens(raw);
  const { readme, sections } = listSections(map);
  return {
    files: map,
    uploads: new Map<string, AssetRecord>(),
    index,
    indexError: null,
    raw,
    tokensError: null,
    tokens,
    tokenNotes: notes,
    components: listComponents(map),
    hasCover: false,
    readme,
    sections,
    assets: listAssets(index, map.keys()),
    empty: false,
  };
}

const card = (group: string) => `<!-- @dsCard group="${group}" -->\n<div></div>\n`;

/** 81 colors whose usage mentions Button, a component named Button, and one that only mentions it. */
const CROWDED = modelOf({
  'tokens.json': JSON.stringify({
    color: { tokens: Array.from({ length: 81 }, (_, i) => ({ name: `tone-${i}`, value: '#112233', usage: `Fill of a Button in state ${i}.` })) },
    spacing: { tokens: [{ name: 'button-gap', value: '4px' }] },
  }),
  'components/Button/preview.html': card('Actions'),
  'components/Button/README.md': '# Button\n\nThe main action.\n',
  'components/Toggle/preview.html': card('Inputs'),
  'components/Toggle/README.md': '# Toggle\n\nA Button that stays pressed.\n',
});

describe('design system search', () => {
  it('lists the component named exactly as the query first, even when 81 tokens mention it', () => {
    const { hits, total } = searchSystem(CROWDED, 'button');
    assert.equal(hits[0]?.label, 'Button');
    assert.equal(hits[0]?.section, 'components');
    assert.deepEqual(hits[0]?.focus, { kind: 'component', name: 'Button' });
    // Enter in the search field opens the first result: the exact component.
    assert.equal(hits[0]?.anchor, anchorId('component', 'Button'));
    assert.equal(total, 81 + 1 + 2 + 2, '81 colors, button-gap, Button and Toggle, and the 2 files under components/Button');
  });

  it('puts the exact names first, then names that contain the query, each in the catalog order', () => {
    const { hits } = searchSystem(CROWDED, 'Button');
    const labels = hits.map((hit) => `${hit.section}:${hit.label}`);
    assert.deepEqual(labels.slice(0, 4), ['components:Button', 'spacing:button-gap', 'colors:tone-0', 'colors:tone-1']);
    assert.deepEqual(labels.slice(4, 6), ['colors:tone-2', 'colors:tone-3']);
  });

  it('caps the list but says how many matched', () => {
    const { hits, total } = searchSystem(CROWDED, 'button');
    assert.equal(hits.length, SEARCH_LIMIT);
    assert.ok(total > hits.length);
    assert.equal(new Set(hits.map((hit) => `${hit.section}:${hit.anchor}:${hit.detail}`)).size, hits.length, 'no hit listed twice');
  });

  it('finds nothing for an empty or unmatched query', () => {
    assert.deepEqual(searchSystem(CROWDED, '   '), { hits: [], total: 0 });
    assert.deepEqual(searchSystem(CROWDED, 'zzz-nothing'), { hits: [], total: 0 });
  });

  it('every hit opens the section and anchor its item is shown at', () => {
    const model = modelOf({
      'README.md': '# Acme\n\nAcme brand.\n',
      'voice.md': '# Voice\n\nHow Acme sounds.\n',
      'tokens.json': JSON.stringify({
        color: { tokens: [{ name: 'acme-ink', value: '#111111' }] },
        type: { groups: [{ name: 'Acme text', styles: [{ name: 'body', fontSize: 15 }] }] },
        spacing: { tokens: [{ name: 'acme-1', value: '4px' }] },
        radius: { tokens: [{ name: 'acme-r', value: 8 }] },
        shadow: { tokens: [{ name: 'acme-s', value: '0 1px 2px #000' }] },
        zIndex: { tokens: [{ name: 'acme-z', value: 100 }] },
      }),
      'components/AcmeCard/preview.html': card('Acme'),
      'assets/Logos/acme.svg': '<svg/>',
    });
    const { hits } = searchSystem(model, 'acme');
    const kinds = new Set(hits.map((hit) => hit.focus?.kind));
    for (const kind of ['token', 'style', 'component', 'section', 'asset', 'file']) assert.ok(kinds.has(kind as Focus['kind']), `a ${kind} hit`);
    assert.ok(hits.some((hit) => hit.section === 'family:zIndex' && hit.detail === 'Z index'));
    for (const hit of hits) {
      if (hit.section === 'files') continue;
      const target = focusTarget(hit.focus!);
      assert.equal(hit.section, target.section, hit.label);
      assert.equal(hit.anchor, target.anchor, hit.label);
    }
  });
});

describe('searching components as the catalog shows them (#59, T59-2)', () => {
  const CATALOG = modelOf({
    'components/Button/preview.html': '<div></div>\n',
    'components/Button/README.md': '# Button\n\nStarts an action.\n',
    'components/Button/Button.d.ts': [
      'export interface ButtonProps {',
      "  /** How loud the button is. */",
      "  variant?: 'primary' | 'ghost';",
      "  size?: 'sm' | 'lg';",
      '  onClick?: () => void;',
      '}',
    ].join('\n'),
    'components/Badge/preview.html': '<!-- @dsCard group="Status" subtitle="Counts and labels" -->\n<div></div>\n',
    'components/Landing/preview.html': '<!-- @dsCard page -->\n<main></main>\n',
  });
  const components = (query: string) => searchSystem(CATALOG, query).hits.filter((hit) => hit.section === 'components');

  it('names each component by the group its catalog heading shows, default groups included', () => {
    assert.deepEqual(components('Button').map((hit) => hit.detail), ['Components']);
    assert.deepEqual(components('Landing').map((hit) => hit.detail), ['Pages']);
    assert.deepEqual(components('Badge').map((hit) => hit.detail), ['Status']);
  });

  it('finds the members of a default group by its heading', () => {
    assert.deepEqual(components('pages').map((hit) => hit.label), ['Landing']);
  });

  it('finds a component by the subtitle its card shows', () => {
    assert.deepEqual(components('labels').map((hit) => hit.label), ['Badge']);
  });

  it('finds a component by a variant or prop its type declares, and says which', () => {
    const ghost = components('ghost');
    assert.deepEqual(ghost.map((hit) => [hit.label, hit.detail]), [['Button', 'Components · variant: ghost']]);
    assert.deepEqual(components('size').map((hit) => [hit.label, hit.detail]), [['Button', 'Components · size']]);
    assert.deepEqual(components('onclick').map((hit) => hit.label), ['Button'], 'a callback prop is a prop too');
    assert.equal(ghost[0]!.anchor, anchorId('component', 'Button'));
  });

  it('keeps a name match ahead of a component that only declares the word', () => {
    const model = modelOf({
      'components/Ghost/preview.html': '<div></div>\n',
      'components/Button/preview.html': '<div></div>\n',
      'components/Button/Button.d.ts': "export interface ButtonProps { variant?: 'primary' | 'ghost' }",
    });
    assert.deepEqual(searchSystem(model, 'ghost').hits.filter((hit) => hit.section === 'components').map((hit) => hit.label), ['Ghost', 'Button']);
  });
});

describe('picking a search hit', () => {
  function view() {
    const log: string[] = [];
    const fake: PickView = {
      go: (section, anchor) => log.push(`go ${section} ${anchor}`),
      openFile: (path) => log.push(`open ${path}`),
      setFocus: (focus) => log.push(`focus ${focus?.kind}:${focus?.name}`),
    };
    return { log, fake };
  }
  const component: Hit = { section: 'components', anchor: anchorId('component', 'Button'), label: 'Button', detail: 'Actions', focus: { kind: 'component', name: 'Button' } };
  const file: Hit = { section: 'files', anchor: '', label: 'README.md', detail: 'components/Button/README.md', focus: { kind: 'file', name: 'components/Button/README.md' } };

  it('a keyboard pick moves focus into the section it opened', () => {
    const { log, fake } = view();
    const into: SectionId | null = pickHit(fake, component, true);
    assert.equal(into, 'components');
    assert.deepEqual(log, [`go components ${anchorId('component', 'Button')}`, 'focus component:Button']);
    assert.equal(pickHit(view().fake, file, true), 'files');
  });

  it('a pointer pick leaves focus where the pointer put it', () => {
    const { log, fake } = view();
    assert.equal(pickHit(fake, file, false), null);
    assert.deepEqual(log, ['open components/Button/README.md', 'focus file:components/Button/README.md']);
  });
});
