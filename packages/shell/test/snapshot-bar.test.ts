/**
 * The Shell's bar as one model for every role and host (`bar.ts`), and its snapshot view (`snapshot.ts`): what the
 * bar shows, its title menu's rows, "Updated 27 minutes ago", and the main action's states.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ShellBoot, ShellCloud } from '@openartifactsai/protocol';
import { barSlots, type BarSlots } from '../src/shell/bar.ts';
import {
  SNAPSHOT_IDLE,
  bootAsKept,
  failureOf,
  isSeparator,
  menuRows,
  nextRunState,
  runSnapshotMain,
  runText,
  setSnapshotActions,
  snapshotOf,
  updatedRefreshMs,
  updatedText,
  updatedTitle,
  useSnapshot,
  type SnapshotRunState,
} from '../src/shell/snapshot.ts';
import { useShell } from '../src/shell/store.ts';
import { translate } from '../src/lib/i18n.ts';

const base: ShellBoot = {
  id: 'art_1',
  url: 'open-artifacts://artifact/art_1',
  title: 'Deck',
  type: 'slides',
  typeTitle: 'Slides',
  root: '/tmp/deck',
  page: 'http://127.0.0.1:4801/slides/t/',
  pageUrl: 'http://127.0.0.1:4801/slides/t/',
  pageKind: 'server',
  problem: null,
  empty: false,
  prompt: null,
  owner: null,
  agentName: 'Agent',
  userName: 'me',
  version: '1',
};

function cloud(role: ShellCloud['role'], extra: Partial<ShellCloud> = {}): ShellCloud {
  return { user: null, role, appOrigin: 'https://site.example', signInUrl: '/in', signOutUrl: '/out', ...extra };
}

const local = { hostToolbar: false };

/** The slots that differ from `from`. */
function differs(slots: BarSlots, from: BarSlots): Partial<BarSlots> {
  const out: Partial<BarSlots> = {};
  for (const key of Object.keys(slots) as Array<keyof BarSlots>) if (slots[key] !== from[key]) (out as Record<string, unknown>)[key] = slots[key];
  return out;
}

describe('what the bar shows, by role and host', () => {
  const owner = barSlots(base, local);

  it('the local owner: the title menu, the save state, peers, History, Share, comments, Ask and Close', () => {
    assert.deepEqual(owner, {
      brand: null, title: 'menu', working: true, saveState: true, aiBadge: true, readOnlyMark: false,
      peers: true, history: true, share: true, comments: 'write', ask: true, dev: true, account: false, close: true,
      snapshot: false, usageNotice: true, short: false,
    });
  });

  it('a host with its own toolbar: no Close', () => {
    assert.deepEqual(differs(barSlots(base, { hostToolbar: true }), owner), { close: false });
  });

  it('a type server’s own Shell: the title as text, no Ask, no Close; a viewer only reads the comments', () => {
    assert.deepEqual(differs(barSlots({ ...base, typeServer: { role: 'owner' } }, local), owner), { title: 'text', ask: false, close: false });
    assert.deepEqual(differs(barSlots({ ...base, typeServer: { role: 'viewer' } }, local), owner), { title: 'text', ask: false, close: false, comments: 'read' });
    assert.equal(barSlots({ ...base, type: 'docs', typeServer: { role: 'owner' } }, local).title, 'menu', 'docs keeps its menu');
  });

  it('a cloud site: the account, its brand, and Ask by role and the owner’s settings', () => {
    const site = { site: { brand: { name: 'Acme' } } };
    assert.deepEqual(differs(barSlots({ ...base, cloud: cloud('owner', site) }, local), owner), { account: true, brand: 'site' });
    assert.deepEqual(differs(barSlots({ ...base, cloud: cloud('editor') }, local), owner), { account: true });
    const settings = { generalAccess: 'restricted', linkRole: 'viewer', editorsCanAskAgent: false } as unknown as NonNullable<ShellCloud['settings']>;
    assert.equal(barSlots({ ...base, cloud: cloud('editor', { settings }) }, local).ask, false);
    assert.equal(barSlots({ ...base, cloud: cloud('editor') }, { hostToolbar: false, settings }).ask, false, 'the share view’s settings win');
    assert.deepEqual(differs(barSlots({ ...base, cloud: cloud('commenter') }, local), owner), { account: true, ask: false });
    assert.deepEqual(differs(barSlots({ ...base, cloud: cloud('viewer') }, local), owner), { account: true, ask: false, comments: 'read' });
  });

  it('docs: the shorter bar', () => {
    assert.deepEqual(differs(barSlots({ ...base, type: 'docs' }, local), owner), { short: true });
  });

  it('a snapshot view: the title (a menu when it has something to list), the read-only mark and the main action; nothing a snapshot cannot do', () => {
    const snapshot = barSlots({ ...base, typeServer: { role: 'viewer' }, snapshot: {} }, local);
    assert.deepEqual(snapshot, {
      brand: null, title: 'text', working: false, saveState: false, aiBadge: false, readOnlyMark: true,
      peers: false, history: false, share: false, comments: null, ask: false, dev: false, account: false, close: false,
      snapshot: true, usageNotice: false, short: false,
    });
    const full = barSlots({ ...base, snapshot: { brand: { label: 'Open Artifacts', href: '/' }, updatedAt: '2026-01-01T00:00:00Z' } }, { hostToolbar: true });
    assert.deepEqual(differs(full, snapshot), { brand: 'snapshot', title: 'snapshot-menu' }, 'when it was updated opens from the title');
    assert.equal(barSlots({ ...base, snapshot: {} }, { hostToolbar: false, snapshotRows: true }).title, 'snapshot-menu', 'so do the page’s rows');
    assert.equal(barSlots({ ...base, snapshot: {} }, { hostToolbar: false, snapshotRows: false }).title, 'text');
    assert.equal(barSlots(base, { hostToolbar: false, snapshotRows: true }).title, 'menu', 'rows mean nothing outside a snapshot view');
    assert.equal(barSlots({ ...base, type: 'docs', snapshot: {} }, local).short, true, 'docs keeps its shorter bar');
    // Whatever else the boot says, a snapshot offers no writer's control.
    const asOwner = barSlots({ ...base, cloud: cloud('owner', { site: { brand: { name: 'Acme' } } }), snapshot: {} }, local);
    assert.deepEqual(differs(asOwner, snapshot), {});
  });
});

describe('the snapshot view’s boot', () => {
  it('keeps only a labelled brand with safe addresses and a real time', () => {
    assert.equal(snapshotOf(base), null);
    assert.equal(snapshotOf(null), null);
    assert.equal(snapshotOf({ snapshot: 'yes' as never }), null);
    assert.deepEqual(snapshotOf({ snapshot: {} }), {});
    assert.deepEqual(
      snapshotOf({ snapshot: { brand: { label: ' Home ', href: 'https://example.com/', logoUrl: '/logo.svg' }, updatedAt: '2026-05-10T12:00:00Z' } }),
      { brand: { label: 'Home', href: 'https://example.com/', logoUrl: '/logo.svg' }, updatedAt: '2026-05-10T12:00:00Z' },
    );
    assert.deepEqual(snapshotOf({ snapshot: { brand: { label: 'Home', href: 'javascript:alert(1)' } } }), {});
    assert.deepEqual(snapshotOf({ snapshot: { brand: { label: 'Home', href: '//evil.example/' } } }), {});
    assert.deepEqual(snapshotOf({ snapshot: { brand: { label: '', href: '/' } } }), {});
    assert.deepEqual(snapshotOf({ snapshot: { brand: { label: 'Home', href: '/', logoUrl: 'data:image/svg+xml,<svg/>' } } }), { brand: { label: 'Home', href: '/' } });
    assert.deepEqual(snapshotOf({ snapshot: { updatedAt: 'yesterday' } }), {});
    const snapshot = { brand: { label: 'Home', href: '/' } };
    assert.equal(snapshotOf({ snapshot }), snapshotOf({ snapshot }), 'the same answer for the same snapshot (a store selector)');
  });

  it('is kept as a viewer’s with no daemon behind it', () => {
    assert.equal(bootAsKept(base), base);
    assert.deepEqual(bootAsKept({ ...base, snapshot: {} }).typeServer, { role: 'viewer' });
    assert.deepEqual(bootAsKept({ ...base, typeServer: { role: 'owner', sharePath: '/share' }, snapshot: {} }).typeServer, { role: 'viewer' });
    useShell.getState().setBoot({ ...base, typeServer: { role: 'owner' }, snapshot: {} });
    assert.deepEqual(useShell.getState().boot?.typeServer, { role: 'viewer' });
    useShell.getState().setBoot({ ...base, typeServer: { role: 'owner' } });
    assert.deepEqual(useShell.getState().boot?.typeServer, { role: 'owner' }, 'any other boot as it came');
    useShell.getState().setBoot(null);
  });
});

describe('when the snapshot was updated', () => {
  const now = Date.parse('2026-05-10T12:00:00Z');

  it('reads as time passes, in each language', () => {
    assert.equal(updatedText('2026-05-10T11:59:40Z', now, 'en'), 'Updated just now');
    assert.equal(updatedText('2026-05-10T11:33:00Z', now, 'en'), 'Updated 27 minutes ago');
    assert.equal(updatedText('2026-05-10T09:00:00Z', now, 'en'), 'Updated 3 hours ago');
    assert.equal(updatedText('2026-05-09T12:00:00Z', now, 'en'), 'Updated yesterday');
    assert.equal(updatedText('2026-05-10T12:05:00Z', now, 'en'), 'Updated just now', 'a clock a little ahead');
    assert.equal(updatedText('2026-05-10T11:33:00Z', now, 'zh-CN'), translate('zh-CN', 'updated', { when: '27分钟前' }));
    assert.equal(updatedText(null, now, 'en'), '');
    assert.equal(updatedText('nonsense', now, 'en'), '');
  });

  it('gives the full date and time as its title, and comes back sooner in the first hour', () => {
    assert.match(updatedTitle('2026-05-10T11:33:00Z', 'en'), /2026/);
    assert.equal(updatedTitle('nonsense', 'en'), '');
    assert.equal(updatedRefreshMs('2026-05-10T11:33:00Z', now), 15_000);
    assert.equal(updatedRefreshMs('2026-05-09T11:33:00Z', now), 300_000);
  });
});

describe('the main action', () => {
  it('moves idle → busy → idle or failed, and a press runs a failed one again', () => {
    let state: SnapshotRunState = SNAPSHOT_IDLE;
    assert.deepEqual(state = nextRunState(state, { type: 'progress', text: 'x' }), SNAPSHOT_IDLE, 'no progress while idle');
    assert.deepEqual(state = nextRunState(state, { type: 'done' }), SNAPSHOT_IDLE);
    assert.deepEqual(state = nextRunState(state, { type: 'start' }), { phase: 'busy', text: null });
    assert.equal(nextRunState(state, { type: 'start' }), state, 'a second press while busy does nothing');
    assert.deepEqual(state = nextRunState(state, { type: 'progress', text: ' Copying 3 of 12… ' }), { phase: 'busy', text: 'Copying 3 of 12…' });
    assert.deepEqual(nextRunState(state, { type: 'done' }), SNAPSHOT_IDLE);
    assert.deepEqual(state = nextRunState(state, { type: 'fail', message: 'No room left' }), { phase: 'failed', message: 'No room left' });
    assert.equal(nextRunState(state, { type: 'progress', text: 'late' }), state, 'late progress after the end is dropped');
    assert.equal(nextRunState(state, { type: 'done' }), state);
    assert.deepEqual(nextRunState(state, { type: 'start' }), { phase: 'busy', text: null });
    assert.deepEqual(nextRunState(state, { type: 'reset' }), SNAPSHOT_IDLE);
    assert.deepEqual(nextRunState({ phase: 'busy', text: null }, { type: 'fail', message: '  ' }), { phase: 'failed', message: null });
  });

  it('shows its label, its progress or its failure', () => {
    assert.equal(runText(SNAPSHOT_IDLE, 'Make a copy', 'en'), 'Make a copy');
    assert.equal(runText({ phase: 'busy', text: null }, 'Make a copy', 'en'), translate('en', 'snapshotBusy'));
    assert.equal(runText({ phase: 'busy', text: 'Copying 3 of 12…' }, 'Make a copy', 'en'), 'Copying 3 of 12…');
    assert.equal(runText({ phase: 'failed', message: null }, 'Make a copy', 'zh-CN'), translate('zh-CN', 'snapshotFailed'));
    assert.equal(runText({ phase: 'failed', message: 'No room left' }, 'Make a copy', 'en'), 'No room left');
    assert.equal(failureOf(new Error(' Nope ')), 'Nope');
    assert.equal(failureOf('Nope'), 'Nope');
    assert.equal(failureOf({ message: 'not an error' }), null);
  });

  it('runs from the store: busy with its progress, then idle; a throw leaves it failed; new actions let a run go', async () => {
    let finish!: () => void;
    let fail!: (error: unknown) => void;
    let progress!: (text: string) => void;
    let runs = 0;
    setSnapshotActions({
      main: {
        label: 'Make a copy',
        icon: null,
        run: (action) => {
          runs += 1;
          progress = action.progress;
          return new Promise<void>((resolve, reject) => {
            finish = resolve;
            fail = reject;
          });
        },
      },
    });
    const first = runSnapshotMain();
    assert.deepEqual(useSnapshot.getState().run, { phase: 'busy', text: null });
    void runSnapshotMain();
    assert.equal(runs, 1, 'no second run while busy');
    progress('Copying 3 of 12…');
    assert.deepEqual(useSnapshot.getState().run, { phase: 'busy', text: 'Copying 3 of 12…' });
    finish();
    await first;
    assert.deepEqual(useSnapshot.getState().run, SNAPSHOT_IDLE);

    const second = runSnapshotMain();
    fail(new Error('No room left'));
    await second;
    assert.deepEqual(useSnapshot.getState().run, { phase: 'failed', message: 'No room left' });

    const third = runSnapshotMain();
    assert.equal(runs, 3, 'a press after a failure runs it again');
    setSnapshotActions({ main: null });
    progress('late');
    finish();
    await third;
    assert.deepEqual(useSnapshot.getState(), { main: null, menu: [], run: SNAPSHOT_IDLE }, 'a replaced run reports nothing');
    await runSnapshotMain();
  });

  it('a handler that throws at once fails too', async () => {
    setSnapshotActions({ main: { label: 'Go', icon: null, run: () => { throw new Error('Signed out'); } } });
    await runSnapshotMain();
    assert.deepEqual(useSnapshot.getState().run, { phase: 'failed', message: 'Signed out' });
    setSnapshotActions({});
  });
});

describe('the title menu’s rows', () => {
  it('keeps labelled links to safe addresses and labelled actions, in order', () => {
    const run = () => {};
    const rows = menuRows([
      { label: 'Report', href: 'https://example.com/report' },
      { label: 'Script', href: 'javascript:alert(1)' },
      { label: '', href: '/x' },
      { label: 'Print', run },
      { label: 'About', href: '/about' },
      { label: 'Broken', run: 'no' as unknown as () => void },
    ]);
    assert.deepEqual(rows.map((row) => 'label' in row && row.label), ['Report', 'Print', 'About']);
    assert.equal('run' in rows[1]! && rows[1].run, run);
    assert.deepEqual(menuRows(undefined), []);
  });

  it('keeps a separator only between two rows', () => {
    const run = () => {};
    const shape = (menu: Parameters<typeof menuRows>[0]) => menuRows(menu).map((row) => (isSeparator(row) ? '—' : row.label));
    assert.deepEqual(shape([{ separator: true }, { label: 'A', run }, { separator: true }, { label: 'B', run }, { separator: true }]), ['A', '—', 'B'], 'none at the start or the end');
    assert.deepEqual(shape([{ label: 'A', run }, { separator: true }, { separator: true }, { label: 'B', run }]), ['A', '—', 'B'], 'two in a row are one');
    assert.deepEqual(shape([{ label: 'A', run }, { separator: true }, { label: 'Bad', href: 'javascript:x' }, { separator: true }, { label: 'B', run }]), ['A', '—', 'B'], 'nor two around a row that was dropped');
    assert.deepEqual(shape([{ separator: true }, { separator: true }]), [], 'separators alone are nothing');
    assert.deepEqual(shape([{ label: 'A', run }, { separator: false as unknown as true }, { label: 'B', run }]), ['A', 'B'], 'only `separator: true` is one');
    assert.deepEqual(shape([null as never, { label: 'A', run }]), ['A']);
  });

  it('setSnapshotActions drops an unlabelled main action and unsafe rows', () => {
    setSnapshotActions({ main: { label: '  ', icon: null, run: () => {} }, menu: [{ label: 'x', href: 'ftp://x' }] });
    assert.deepEqual(useSnapshot.getState(), { main: null, menu: [], run: SNAPSHOT_IDLE });
  });
});

describe('the bar’s chat button', () => {
  it('says Chat, and its hint and accessible name say who is on the other side', () => {
    assert.equal(translate('en', 'ask', { agent: 'Claude' }), 'Chat');
    assert.equal(translate('en', 'messageAgent', { agent: 'Claude' }), 'Chat with Claude');
    assert.equal(translate('zh-CN', 'ask', { agent: 'Claude' }), '聊天');
    assert.equal(translate('zh-CN', 'messageAgent', { agent: 'Claude' }), '和 Claude 聊天');
  });
});
