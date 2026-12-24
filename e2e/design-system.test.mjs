// End-to-end tests of the design-system type: the shared main path (lib/editor.mjs), plus what only a design
// system has: `generate`, uploads into an asset group, `list`, the Welcome page of an empty system, and files dropped
// on an asset group.
//
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';
import { buttonNamed, clickOn, editorSuite, serverRecord, startWait, textIn } from './lib/editor.mjs';
import { screenshots } from './lib/browser.mjs';
import { png, until } from './lib/http.mjs';
import { copyFixture, tmpDir } from './lib/target.mjs';

const T = { timeout: 90000 };
const README = 'project/README.md';
const shots = screenshots();
const indexOf = root => JSON.parse(fs.readFileSync(path.join(root, 'project', 'design-system.json'), 'utf8'));

editorSuite({
  type: 'design-system',
  make: (ctx, root) => copyFixture('design-system', root),
  broken: (ctx, root) => {
    copyFixture('design-system', root);
    const file = path.join(root, 'project', 'design-system.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), namespace: 'Smoke System' }));
  },
  pageText: 'Smoke System',
  save: { file: README, edit: text => `${text}\nSaved by the page.\n` },
  diskEdit: {
    apply: ctx => fs.appendFileSync(path.join(ctx.root, README), '\nEdited on disk, shown on the overview.\n'),
    text: 'Edited on disk, shown on the overview.',
  },

  offline(ctx) {
    it('check refuses a namespace that is no JavaScript name, and design-system.json that is no JSON', T, async () => {
      const bad = path.join(tmpDir('ds-namespace'), 'artifact');
      ctx.spec.broken(ctx, bad);
      const out = await ctx.cli.run(['check', bad, '--json']);
      assert.equal(out.code, 1);
      assert.ok(out.json.findings.some(f => f.level === 'error' && /namespace/i.test(f.message)), out.stdout);
      fs.writeFileSync(path.join(bad, 'project', 'design-system.json'), '{ not json');
      const json = await ctx.cli.run(['check', bad]);
      assert.equal(json.code, 1, json.stdout);
    });

    it('generate writes the generated files, then finds them up to date', T, async () => {
      const root = path.join(tmpDir('ds-generate'), 'artifact');
      copyFixture('design-system', root);
      const first = await ctx.cli.run(['generate', root]);
      assert.equal(first.code, 0, first.stderr);
      assert.match(first.stdout, /^wrote {3}project\/tokens\.css$/m, first.stdout);
      assert.ok(fs.existsSync(path.join(root, 'project', 'tokens.css')));
      const again = await ctx.cli.run(['generate', root]);
      assert.equal(again.code, 0);
      assert.equal(again.stdout.trim(), 'Generated files are up to date.');
    });

    it('upload --group prints the record for an asset group, which the index then takes', T, async () => {
      const root = path.join(tmpDir('ds-upload'), 'artifact');
      copyFixture('design-system', root);
      const file = path.join(tmpDir('ds-upload-src'), 'Mark.png');
      fs.writeFileSync(file, png([9, 8, 7]));
      const out = await ctx.cli.json(['upload', root, file, '--group', 'Logos']);
      assert.equal(out.record.name, 'Mark.png');
      assert.match(out.url, /^\/_blob\/[0-9a-f]{32}$/);
      assert.equal(out.record.type, 'image/png');
      assert.deepEqual(out.indexPath.slice(0, 3), ['assetGroups', 'Logos', 'files']);
      assert.equal(out.shownAs, 'assets/Logos/Mark.png');
      assert.ok(fs.readdirSync(path.join(root, '_blobs')).some(f => f.startsWith(out.record.blob)), 'nothing under _blobs/');
      // As `next` says, the agent writes the record into the index.
      const index = indexOf(root);
      index.assetGroups.Logos.files[out.indexPath[3]] = out.record;
      index.assetGroups.Logos.order.push(out.record.name);
      fs.writeFileSync(path.join(root, 'project', 'design-system.json'), JSON.stringify(index, null, 2));
      const check = await ctx.cli.run(['check', root]);
      assert.equal(check.code, 0, check.stdout);
      const noGroup = await ctx.cli.run(['upload', root, file]);
      assert.notEqual(noGroup.code, 0);
      assert.match(noGroup.stderr + noGroup.stdout, /MISSING_GROUP/);
      const slash = await ctx.cli.run(['upload', root, file, '--group', 'a/b']);
      assert.equal(slash.code, 1, slash.stdout);
    });

    it('list finds the design system', T, async () => {
      const found = await ctx.cli.json(['list', path.dirname(ctx.root)]);
      assert.equal(found.systems.length, 1, JSON.stringify(found));
      assert.equal(found.systems[0].namespace, 'SmokeSystem');
      assert.equal(found.systems[0].root, ctx.root);
    });
  },

  online(ctx) {
    it('the host and CLI agree on encoded groups and imported blobs resolve by logical path', T, async () => {
      const { root, url } = await ctx.openNew('unicode');
      const { secret } = serverRecord(ctx);
      const file = path.join(tmpDir('ds-unicode'), '标记 1.png');
      const bytes = png([4, 6, 8]);
      fs.writeFileSync(file, bytes);
      const group = '品牌 A';
      const groupKey = '~e5~93~81~e7~89~8c~20A';
      const cli = await ctx.cli.json(['upload', root, file, '--group', group]);
      assert.equal(cli.indexPath[1], groupKey);
      const action = await fetch(new URL('/__open-artifacts/actions/upload', url), {
        method: 'POST', headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
        body: JSON.stringify({ root, args: { group, file } }),
      });
      assert.equal(action.status, 200);
      const { upload } = await action.json();
      assert.deepEqual(upload.indexPath, cli.indexPath);
      assert.deepEqual(upload.record, cli.record);
      const index = indexOf(root);
      index.assetGroups[groupKey] = { name: group, files: { [cli.indexPath[3]]: cli.record } };
      fs.writeFileSync(path.join(root, 'project/design-system.json'), JSON.stringify(index));
      fs.renameSync(path.join(root, '_blobs'), path.join(root, 'project/_blobs'));
      const logical = new URL('project/assets/' + encodeURIComponent(group) + '/' + encodeURIComponent(cli.record.name), url);
      for (const target of [logical, new URL(cli.url, url)]) {
        const response = await fetch(target);
        assert.equal(response.status, 200, target.href);
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
      }
      fs.mkdirSync(path.join(root, 'project/assets', group), { recursive: true });
      const replacement = png([6, 8, 1]);
      fs.writeFileSync(path.join(root, 'project/assets', group, cli.record.name), replacement);
      assert.deepEqual(Buffer.from(await (await fetch(logical)).arrayBuffer()), replacement);
    });
  },

  chrome(ctx) {
    it('the global shell shares, exports the project ZIP and anchors comments on tokens', T, async (t) => {
      const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
      const workspace = tmpDir('ds-frame');
      const root = path.join(workspace, 'system');
      copyFixture('design-system', root);
      const previous = process.env.OPEN_ARTIFACTS_HOME;
      process.env.OPEN_ARTIFACTS_HOME = path.join(workspace, 'daemon');
      t.after(() => {
        if (previous === undefined) delete process.env.OPEN_ARTIFACTS_HOME;
        else process.env.OPEN_ARTIFACTS_HOME = previous;
      });
      const daemon = await startDaemon({ port: 0, quiet: true, builtinTypesDir: ctx.work });
      const browser = await ctx.browser();
      let page;
      try {
        const artifact = await daemon.tools.call('Artifact', { action: 'adopt', folder: root, type_url: 'open-artifacts://type/design-system' }, { harness: 'cli', session: null, workspace });
        page = await browser.load(artifact.view_url, { ready: "document.querySelector('[data-comments-button]')" });
        const shellButton = "document.querySelector('[data-comments-button] button')";
        assert.ok(await page.evaluate(shellButton + ' !== null'), 'the shell owns the comment button');
        assert.ok(await page.waitFor("document.querySelector('.ds-pages')"));
        const editorControls = await page.evaluateAll("document.querySelector('.ds-pages') ? document.querySelectorAll('header [data-comments-button], header button[aria-label=Share], [data-export-row], [data-comment-badge]').length : null");
        assert.deepEqual(editorControls.filter(value => value !== null), [0], 'the framed editor has no duplicate controls or new-thread badges in browse mode');
        await clickOn(page, buttonNamed('Share'));
        // The cards start closed: this network's is opened by its row.
        assert.ok(await page.waitFor("document.querySelector('[data-share-card-toggle=local]')"));
        await clickOn(page, "document.querySelector('[data-share-card-toggle=local]')");
        assert.ok(await page.waitFor("document.querySelector('[aria-label=\"General access\"]')"));
        await clickOn(page, buttonNamed('Export'));
        const downloadDir = tmpDir('ds-frame-zip');
        await browser.downloadsTo(downloadDir);
        await clickOn(page, "document.querySelector('[data-export-row]')");
        const zip = () => fs.readdirSync(downloadDir).find(f => f.endsWith('.zip'));
        assert.ok(await until(zip, 15000), 'the shell downloaded the project archive');
        const bytes = fs.readFileSync(path.join(downloadDir, zip()));
        assert.equal(bytes.readUInt32LE(0), 0x04034b50);
        assert.ok(bytes.includes(Buffer.from('project/design-system.json')));

        await clickOn(page, shellButton);
        assert.ok(await page.waitFor("document.querySelector('main[data-commenting]')"));
        await page.evaluateAll("document.querySelector('button[aria-label^=\"ink in light\"]')?.click()");
        const layer = "document.querySelector('[data-comments-layer]')?.shadowRoot";
        assert.ok(await page.waitFor(layer + "?.querySelector('[data-comment-card] textarea')"));
        assert.ok(!(await page.evaluateAll("!!document.querySelector('button[aria-label^=\"ink in light\"][aria-expanded=true]')")).includes(true), 'commenting on the swatch also opened its color picker');
        await page.type('Review this token');
        await page.press('Enter');
        const commentFile = path.join(root, 'comments.json');
        assert.ok(await until(() => fs.existsSync(commentFile) && fs.readFileSync(commentFile, 'utf8').includes('Review this token'), 10000));
        const { threads } = JSON.parse(fs.readFileSync(commentFile, 'utf8'));
        assert.deepEqual(JSON.parse(threads[0].anchor), { kind: 'token', family: 'color', name: 'ink' });
        await clickOn(page, shellButton);
        assert.ok(await page.waitFor("document.querySelector('[data-comments-dot]')"), 'the shell shows the new comment');
        assert.ok(await page.waitFor("document.querySelector('.ds-pages') && !document.querySelector('[data-comments-layer]')"), 'leaving comment mode closes the thread card');
        await clickOn(page, buttonNamed('Comment options'));
        await clickOn(page, "[...document.querySelectorAll('[role=menuitem]')].find(el => el.textContent.includes('Show all comments'))");
        assert.ok(await page.waitFor("document.querySelector('[data-comments-panel-layer]')?.shadowRoot?.querySelector('[data-comments-panel]')?.textContent.includes('Review this token')"));
      } finally {
        await page?.close();
        await browser.dropDownloads();
        daemon.close();
      }
    });

    // 2026-11-27: a comment begun on an item is set aside on its badge while one on the whole system is written.
    it('writes a comment on the whole system from All comments, setting aside one begun on a token until its badge is pressed', T, async (t) => {
      const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
      const workspace = tmpDir('ds-whole');
      const root = path.join(workspace, 'system');
      copyFixture('design-system', root);
      const previous = process.env.OPEN_ARTIFACTS_HOME;
      process.env.OPEN_ARTIFACTS_HOME = path.join(workspace, 'daemon');
      t.after(() => {
        if (previous === undefined) delete process.env.OPEN_ARTIFACTS_HOME;
        else process.env.OPEN_ARTIFACTS_HOME = previous;
      });
      const daemon = await startDaemon({ port: 0, quiet: true, builtinTypesDir: ctx.work });
      const browser = await ctx.browser();
      let page;
      try {
        const artifact = await daemon.tools.call('Artifact', { action: 'adopt', folder: root, type_url: 'open-artifacts://type/design-system' }, { harness: 'cli', session: null, workspace });
        page = await browser.load(artifact.view_url, { ready: "document.querySelector('[data-comments-button]')" });
        const shellButton = "document.querySelector('[data-comments-button] button')";
        const inFrame = async (expression) => (await page.evaluateAll(`document.querySelector('.ds-pages') ? (${expression}) : undefined`)).find((value) => value !== undefined && value !== null);
        const itemLayer = "document.querySelector('[data-comments-layer]')?.shadowRoot";
        const panel = "document.querySelector('[data-comments-panel-layer]')?.shadowRoot?.querySelector('[data-comments-panel]')";
        const box = `${panel}?.querySelector('textarea[aria-label="Add a comment"]')`;
        const parked = "document.querySelector('[data-comment-badge][data-comment-parked]')";
        assert.ok(await page.waitFor("document.querySelector('.ds-pages')"));
        await clickOn(page, shellButton);
        assert.ok(await page.waitFor("document.querySelector('main[data-commenting]')"));
        await page.evaluateAll("document.querySelector('button[aria-label^=\"ink in light\"]')?.click()");
        assert.ok(await page.waitFor(itemLayer + "?.querySelector('[data-comment-card] textarea')"));
        await page.type('Darker ink');
        // The panel's composer opens with nothing refused; the words wait on the token's badge.
        await clickOn(page, buttonNamed('Comment options'));
        await clickOn(page, "[...document.querySelectorAll('[role=menuitem]')].find(el => el.textContent.includes('Show all comments'))");
        assert.ok(await page.waitFor(`${panel}?.querySelector('[data-comments-compose]')`, 5000), 'the panel has no Add comment');
        await page.evaluateAll(`${panel}?.querySelector('[data-comments-compose]')?.click()`);
        assert.ok(await page.waitFor(`${box} && ${box}.value === '' && ${parked} && !${itemLayer}?.querySelector('[data-comment-card] textarea')`, 5000), 'the comment on the token was not set aside');
        assert.equal(await inFrame(`${parked}.getAttribute('aria-label')`), 'Your draft comment');
        assert.ok(!(await page.evaluateAll(`!!${panel}?.querySelector('[data-comments-compose-refused]')`)).includes(true), 'the panel refused');
        await page.evaluateAll(`${box}?.focus()`);
        await page.type('The system reads well');
        await page.press('Enter');
        const commentFile = path.join(root, 'comments.json');
        const saved = () => fs.existsSync(commentFile) && JSON.parse(fs.readFileSync(commentFile, 'utf8')).threads.find((thread) => thread.messages.some((m) => m.text === 'The system reads well'));
        assert.ok(await until(saved, 10000), 'the comment on the whole system was not saved');
        assert.equal(saved().anchor, '{}');
        assert.equal(saved().label, 'Whole design system');
        assert.ok(await page.waitFor(`${panel}?.querySelector('[data-comment-whole-artifact]')?.textContent.includes('Whole artifact')`, 5000), 'the row does not say Whole artifact');
        // The badge takes the comment up again, with its words, beside the token.
        await page.evaluateAll(`${parked}?.click()`);
        assert.ok(await page.waitFor(`${itemLayer}?.querySelector('[data-comment-card] textarea')?.value === 'Darker ink' && !${parked}`, 5000), 'the comment set aside did not come back with its words');
        assert.deepEqual(page.problems, []);
      } finally {
        await page?.close();
        daemon.close();
      }
    });

    it('a comment whose place cannot be read opens its card in full view, beside or over the open All comments panel', T, async (t) => {
      const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
      const workspace = tmpDir('ds-unplaced');
      const root = path.join(workspace, 'system');
      copyFixture('design-system', root);
      const at = '2026-12-23T12:00:00.000Z';
      const thread = (id, anchor, text) => ({ id, anchor, label: 'Comment', location: {}, status: 'open', createdAt: at, updatedAt: at, messages: [{ id: `m_${id}`, author: { kind: 'person', name: 'Sam' }, text, at }] });
      fs.writeFileSync(path.join(root, 'comments.json'), JSON.stringify({ version: 1, threads: [thread('c_0000000001', '{"kind":"hologram","name":"ink"}', 'Where was this?'), ...[2, 3, 4, 5].map((n) => thread(`c_000000000${n}`, '{}', `About the system ${n}`))] }));
      const previous = process.env.OPEN_ARTIFACTS_HOME;
      process.env.OPEN_ARTIFACTS_HOME = path.join(workspace, 'daemon');
      t.after(() => {
        if (previous === undefined) delete process.env.OPEN_ARTIFACTS_HOME;
        else process.env.OPEN_ARTIFACTS_HOME = previous;
      });
      const daemon = await startDaemon({ port: 0, quiet: true, builtinTypesDir: ctx.work });
      const browser = await ctx.browser();
      let page;
      try {
        const artifact = await daemon.tools.call('Artifact', { action: 'adopt', folder: root, type_url: 'open-artifacts://type/design-system' }, { harness: 'cli', session: null, workspace });
        page = await browser.load(artifact.view_url, { ready: "document.querySelector('[data-comments-button]')" });
        const panel = "document.querySelector('[data-comments-panel-layer]')?.shadowRoot?.querySelector('[data-comments-panel]')";
        const card = "document.querySelector('[data-comments-layer]')?.shadowRoot?.querySelector('[data-comment-card]')";
        // The page draws the card on top at every corner of the card and of its note.
        const seen = `(() => {
          const card = ${card};
          const note = card?.querySelector('[data-cds-part=footnote]');
          if (!note?.textContent.includes('cannot be read')) return false;
          const layer = document.querySelector('[data-comments-layer]');
          return [card, note].every((el) => {
            const r = el.getBoundingClientRect();
            const inset = el === card ? 14 : 1;
            return [r.left + inset, r.right - inset].every((x) => [r.top + inset, r.bottom - inset].every((y) => document.elementFromPoint(x, y) === layer));
          });
        })()`;
        assert.ok(await page.waitFor("document.querySelector('.ds-pages')"));
        await clickOn(page, buttonNamed('Comment options'));
        await clickOn(page, "[...document.querySelectorAll('[role=menuitem]')].find(el => el.textContent.includes('Show all comments'))");
        assert.ok(await page.waitFor(`${panel}?.textContent.includes('Where was this?')`, 5000), 'the panel does not list the comment');
        const row = `[...(${panel}?.querySelectorAll('[data-cds=CommentCard]') ?? [])].find((el) => el.textContent.includes('Where was this?'))`;
        await page.evaluateAll(`${row}?.click()`);
        assert.ok(await page.waitFor(card, 5000), 'the card did not open');
        await shots(page, 'unplaced-wide.png');
        assert.ok(await page.waitFor(seen, 5000), 'the open panel covers the card');
        assert.ok(await page.waitFor(`${card} && ${panel} && ${card}.getBoundingClientRect().right <= ${panel}.getBoundingClientRect().left`, 5000), 'the card is not beside the panel');
        // A comment on the whole system opened next: its own card shows, not the one before it.
        const shown = `[...document.querySelectorAll('*')].flatMap((el) => [...(el.shadowRoot?.querySelectorAll('[data-comment-card]') ?? [])]).filter((el) => el.getClientRects().length).map((el) => el.textContent).join('|')`;
        await page.evaluateAll(`[...(${panel}?.querySelectorAll('[data-cds=CommentCard]') ?? [])].find((el) => el.textContent.includes('About the system 2'))?.click()`);
        assert.ok(await page.waitFor(`(${shown}).includes('About the system 2') && !(${shown}).includes('Where was this?')`, 5000), 'the card of the comment that was opened');
        await page.evaluateAll(`${row}?.click()`);
        assert.ok(await page.waitFor(seen, 5000));
        // Too narrow for both side by side: the card is over the panel.
        await page.cdp('Emulation.setDeviceMetricsOverride', { width: 480, height: 800, deviceScaleFactor: 1, mobile: false });
        assert.ok(await page.waitFor(`window.innerWidth <= 480 && ${card}`, 5000));
        await page.waitFor(seen, 5000);
        await shots(page, 'unplaced-narrow.png');
        assert.ok((await page.evaluateAll(seen)).includes(true), 'the open panel covers the card in a narrow window');
        assert.deepEqual(page.problems, []);
      } finally {
        await page?.close();
        daemon.close();
      }
    });

    it('the overview shows the README, and opening the page writes the generated files', T, async () => {
      const page = ctx.page();
      assert.ok(page, 'the page did not open');
      assert.ok(await page.waitFor(textIn('Warm paper surfaces, one terracotta accent.'), 10000), 'the overview does not show the README');
      for (const file of ['tokens.css', 'manifest.json']) {
        assert.ok(await until(() => fs.existsSync(path.join(ctx.root, 'project', file)), 10000), `opening the page did not write project/${file}`);
      }
    });

    it('an empty system offers to start from code, and that request reaches wait', T, async () => {
      const root = path.join(tmpDir('ds-empty'), 'Empty System');
      fs.mkdirSync(root);
      const out = await ctx.cli.json(['open', root, '--type', 'design-system', '--title', 'Empty System', '--json']);
      const w = await startWait(ctx, root, 60);
      const page = await (await ctx.browser()).load(out.url, { ready: textIn('Sync from GitHub'), settle: 800 });
      try {
        await clickOn(page, `[...document.querySelectorAll('button')].find(b => b.textContent.startsWith('Sync from GitHub'))`, 'Sync from GitHub');
        const { code, stdout } = await w.done;
        assert.equal(code, 0, stdout);
        assert.match(stdout, /GitHub repository/);
        assert.deepEqual(page.problems, []);
      } finally {
        w.child.kill('SIGTERM');
        await page.close();
      }
    });

    it('hands the connector route to the agent with its source-selection instructions', T, async () => {
      const root = path.join(tmpDir('ds-connectors'), 'Empty System');
      fs.mkdirSync(root);
      const out = await ctx.cli.json(['open', root, '--type', 'design-system', '--json']);
      const w = await startWait(ctx, root, 60);
      const page = await (await ctx.browser()).load(out.url, { ready: textIn('Build from connectors') });
      try {
        await clickOn(page, `[...document.querySelectorAll('button')].find(b => b.textContent.startsWith('Build from connectors'))`, 'Build from connectors');
        const { code, stdout } = await w.done;
        assert.equal(code, 0, stdout);
        assert.match(stdout, /which sources are available/);
        assert.deepEqual(page.problems, []);
      } finally {
        w.child.kill('SIGTERM');
        await page.close();
      }
    });

    it('keeps the brand book mounted while navigating and renders the selected preview theme', T, async () => {
      const { url } = await ctx.openNew('theme');
      const page = await (await ctx.browser()).load(url, { ready: textIn('Warm paper surfaces') });
      try {
        await clickOn(page, `[...document.querySelectorAll('nav button')].find(b => b.textContent.startsWith('Components'))`, 'Components');
        assert.ok(await page.waitFor(`document.querySelector('iframe[title="Button preview"]')?.contentDocument?.documentElement.dataset.theme === 'light'`, 8000));
        await page.evaluate(`(() => {
          const select = document.querySelector('[aria-label="Component preview theme"]');
          select.value = 'dark';
          select.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        assert.ok(await page.waitFor(`document.querySelector('iframe[title="Button preview"]')?.contentDocument?.documentElement.dataset.theme === 'dark'`, 8000));
        assert.ok(await page.evaluate(textIn('Warm paper surfaces')));
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });

    it('explains a missing local preview library in the component gallery', T, async () => {
      const { root, url } = await ctx.openNew('missing-preview-library');
      const index = indexOf(root);
      index.libraries = [{ name: 'fixture-library', version: '1.0.0', file: 'components/lib/missing.js' }];
      fs.writeFileSync(path.join(root, 'project', 'design-system.json'), JSON.stringify(index), 'utf8');
      const page = await (await ctx.browser()).load(url, { ready: textIn('Warm paper surfaces') });
      try {
        await clickOn(page, `[...document.querySelectorAll('nav button')].find(b => b.textContent.startsWith('Components'))`, 'Components');
        const preview = `document.querySelector('iframe[title="Button preview"]')`;
        const message = 'Could not load preview dependency: component library';
        assert.ok(await page.waitFor(`${preview}?.parentElement?.textContent.includes(${JSON.stringify(message)})`, 10000),
          'the preview did not explain the missing dependency');
        assert.ok(await page.evaluate(`${preview}?.parentElement?.textContent.includes('Ask agent to fix')`));
        assert.equal(await page.evaluate(`${preview}?.parentElement?.textContent.includes('missing.js')`), false);
      } finally {
        await page.close();
      }
    });

    it('collapses 120 components in 9 groups from the sidebar and the view, reveals a search hit and remembers it', T, async () => {
      const { root, url } = await ctx.openNew('component-groups');
      for (let i = 0; i < 120; i++) {
        const name = `Item${String(i).padStart(3, '0')}`;
        const dir = path.join(root, 'project', 'components', name);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'preview.html'), `<!-- @dsCard group="Group ${i % 8}" -->\n<p>${name}</p>\n`);
      }
      const browser = await ctx.browser();
      let page = await browser.load(url, { ready: textIn('Warm paper surfaces') });
      const card = name => `document.getElementById('ds-component-${name}')`;
      // Collapsed cards keep their layout width, so hidden is by CSS visibility.
      const shown = name => `${card(name)}?.checkVisibility({ visibilityProperty: true }) === true`;
      const heading = `document.getElementById('ds-group-Group%200')`;
      const row = `[...document.querySelectorAll('[data-ds-nav] button')].find(b => b.textContent === 'Group 015')`;
      try {
        await clickOn(page, `document.querySelector('[data-ds-tree-toggle]')`, 'Component groups');
        // 8 marked groups and the default one, which holds the fixture's Button.
        assert.ok(await page.waitFor(`document.querySelectorAll('[data-tree-group]').length === 9`, 8000));
        await clickOn(page, `[...document.querySelectorAll('[data-ds-nav] button')].find(b => b.textContent === 'Collapse all')`, 'Collapse all');
        assert.ok(await page.waitFor(`${card('Item000')} && !(${shown('Item000')}) && ${heading}.getAttribute('aria-expanded') === 'false'`, 8000));
        // Keyboard: → opens, ← closes, Enter opens again; sidebar and view stay in step.
        await page.evaluate(`${heading}.focus()`);
        await page.press('ArrowRight');
        assert.ok(await page.waitFor(shown('Item000'), 8000), '→ expands');
        await page.press('ArrowLeft');
        assert.ok(await page.waitFor(`!(${shown('Item000')})`, 8000), '← collapses');
        await page.press('Enter');
        assert.ok(await page.waitFor(`${shown('Item000')} && document.querySelector('[aria-label="Group 0 group"]').getAttribute('aria-expanded') === 'true'`, 8000), 'Enter expands');
        // A component picked from the sidebar, in a group collapsed in between, opens the group.
        await clickOn(page, row, 'Group 0 row');
        await page.evaluate(`${heading}.click()`);
        await page.evaluate(`(() => {
          const input = document.querySelector('[data-search]');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Item009');
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await clickOn(page, `[...document.querySelectorAll('[data-ds-nav] li button')].find(b => b.textContent.startsWith('Item009'))`, 'search hit');
        assert.ok(await page.waitFor(shown('Item009'), 8000), 'the search hit opens its group');
        assert.deepEqual(page.problems, []);
        await page.close();
        page = await browser.load(url, { ready: textIn('Warm paper surfaces') });
        assert.ok(await page.waitFor(`${shown('Item009')} && ${card('Item002')} && !(${shown('Item002')})`, 8000), 'remembered after reload');
        await page.evaluate(`[...document.querySelectorAll('[data-tree-item]')].find(b => b.textContent === 'Item009').focus()`);
        await page.press('Enter');
        assert.ok(await page.waitFor(`document.activeElement === ${card('Item009')}`, 8000), 'keyboard activation moves into the card');
      } finally {
        await page.close();
      }
    });

    it('keeps wide previews loaded in a collapsed group and lands a search inside one on screen', T, async () => {
      const { root, url } = await ctx.openNew('wide-component-groups');
      for (let i = 0; i < 30; i++) {
        const name = `Wide${String(i).padStart(3, '0')}`;
        const dir = path.join(root, 'project', 'components', name);
        fs.mkdirSync(dir, { recursive: true });
        // Wider than the column, so the card scales it to the width it measures.
        fs.writeFileSync(path.join(dir, 'preview.html'), `<!-- @dsCard group="Group ${i % 3}" width="1600" height="700" -->\n<p>${name}</p>\n`);
      }
      const browser = await ctx.browser();
      let page = await browser.load(url, { ready: textIn('Warm paper surfaces') });
      const card = name => `document.getElementById('ds-component-${name}')`;
      const heading = group => `document.getElementById('ds-group-Group%20${group}')`;
      const frame = `document.querySelector('iframe[title="Wide000 preview"]')`;
      try {
        await clickOn(page, `[...document.querySelectorAll('nav button')].find(b => b.textContent.startsWith('Components'))`, 'Components');
        await page.evaluate(`${heading(0)}.scrollIntoView()`);
        assert.ok(await page.waitFor(`${frame}?.contentDocument?.body?.innerText.includes('Wide000')`, 10000), 'the preview loads');
        await page.evaluate(`${frame}.contentWindow.kept = true`);
        await page.evaluate(`${heading(0)}.click()`);
        assert.ok(await page.waitFor(`${heading(0)}.getAttribute('aria-expanded') === 'false'`, 8000));
        await new Promise(done => setTimeout(done, 500));
        assert.equal(await page.evaluate(`${frame}?.contentWindow.kept === true`), true, 'collapsing keeps the preview loaded');
        // Nothing collapsed takes focus: Tab goes from one heading to the next.
        await page.evaluate(`${heading(0)}.focus()`);
        await page.press('Tab');
        assert.equal(await page.evaluate(`document.activeElement?.id`), 'ds-group-Group%201');
        for (const group of [1, 2]) await page.evaluate(`${heading(group)}.click()`);
        // A page that opens with the groups collapsed, then a search into the last one.
        await page.close();
        page = await browser.load(url, { ready: textIn('Warm paper surfaces') });
        assert.ok(await page.waitFor(`${heading(2)}?.getAttribute('aria-expanded') === 'false'`, 8000));
        await page.evaluate(`(() => {
          const input = document.querySelector('[data-search]');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Wide029');
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await clickOn(page, `[...document.querySelectorAll('[data-ds-nav] li button')].find(b => b.textContent.startsWith('Wide029'))`, 'search hit');
        assert.ok(await page.waitFor(`document.querySelector('iframe[title="Wide029 preview"]')?.contentDocument?.body?.innerText.includes('Wide029')`, 10000));
        await new Promise(done => setTimeout(done, 1500));
        const at = await page.evaluate(`(() => {
          const item = ${card('Wide029')}.getBoundingClientRect(), view = document.querySelector('[data-ds-content]').getBoundingClientRect();
          return { top: item.top - view.top, bottom: item.bottom - view.top, height: view.height };
        })()`);
        assert.ok(at.top >= 0 && at.top < at.height / 2, `the card is on screen: ${JSON.stringify(at)}`);
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });

    it('never collapses a single group, in the tree or the view, and keeps the stored choice for a second one', T, async () => {
      const { root, url } = await ctx.openNew('one-component-group');
      // The fixture's Button is in the Actions group; this adds a second one.
      const extra = path.join(root, 'project', 'components', 'Extra');
      const addExtra = () => {
        fs.mkdirSync(extra, { recursive: true });
        fs.writeFileSync(path.join(extra, 'preview.html'), '<!-- @dsCard group="Extra group" -->\n<p>Extra</p>\n');
      };
      addExtra();
      const browser = await ctx.browser();
      let page = await browser.load(url, { ready: textIn('Warm paper surfaces') });
      const reload = async () => {
        await page.close();
        page = await browser.load(url, { ready: textIn('Warm paper surfaces') });
      };
      const shown = `document.getElementById('ds-component-Button')?.checkVisibility({ visibilityProperty: true }) === true`;
      const listed = `!!document.querySelector('[data-tree-item]')`;
      const treeButtons = `[...document.querySelectorAll('[data-ds-nav] button')].filter(b => b.textContent === 'Collapse all' || b.textContent === 'Expand all' || b.getAttribute('aria-label') === 'Actions group').length`;
      // Earlier cases may leave their own entries in this browser: this artifact's is the one naming its group.
      const stored = `Object.entries(localStorage).find(([key, value]) => key.startsWith('open-artifacts-design-system:groups:') && value.includes('Extra group'))?.[1] ?? ''`;
      const components = `[...document.querySelectorAll('nav button')].find(b => b.textContent.startsWith('Components'))`;
      try {
        await clickOn(page, `document.querySelector('[data-ds-tree-toggle]')`, 'Component groups');
        await clickOn(page, `[...document.querySelectorAll('[data-ds-nav] button')].find(b => b.textContent === 'Collapse all')`, 'Collapse all');
        await clickOn(page, components, 'Components');
        assert.ok(await page.waitFor(`document.getElementById('ds-component-Button') && !(${shown}) && !(${listed})`, 8000));
        fs.rmSync(extra, { recursive: true });
        await reload();
        await clickOn(page, components, 'Components');
        assert.ok(await page.waitFor(`${shown} && ${listed}`, 8000), 'tree and view both show the only group');
        assert.equal(await page.evaluate(treeButtons), 0, 'nothing to collapse it with');
        // ← on a component goes to its group row; neither it nor picking the row touches the stored choice.
        await page.evaluate(`document.querySelector('[data-tree-item]').focus()`);
        await page.press('ArrowLeft');
        assert.equal(await page.evaluate(`document.activeElement?.textContent`), 'Actions1');
        await page.press('ArrowLeft');
        await page.press('Enter');
        await new Promise(done => setTimeout(done, 500));
        assert.ok(await page.evaluate(`${shown} && ${listed}`));
        assert.match(await page.evaluate(stored), /"Actions"/, 'the stored choice is not erased');
        addExtra();
        await reload();
        await clickOn(page, components, 'Components');
        assert.ok(await page.waitFor(`document.getElementById('ds-component-Button') && !(${shown}) && !(${listed})`, 8000), 'restored with two groups');
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });

    it('creates from selected brand files after the asset record is saved', T, async () => {
      const root = path.join(tmpDir('ds-intake'), 'Brand intake');
      fs.mkdirSync(root);
      const out = await ctx.cli.json(['open', root, '--type', 'design-system', '--json']);
      const w = await startWait(ctx, root, 60);
      const page = await (await ctx.browser()).load(out.url, { ready: textIn('Upload brand files') });
      try {
        await clickOn(page, `[...document.querySelectorAll('button')].find(b => b.textContent.startsWith('Upload brand files'))`, 'Upload brand files');
        await page.evaluate(`(() => {
          const dt = new DataTransfer();
          dt.items.add(new File([new Uint8Array(${JSON.stringify([...png([8, 6, 4])])})], 'mark.png', { type: 'image/png' }));
          document.querySelector('input[type=file]').files = dt.files;
          document.querySelector('input[type=file]').dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        assert.ok(await until(() => indexOf(root).assetGroups?.Other?.files?.['mark.png'], 10000), 'selecting a file should save it before the handoff');
        await clickOn(page, buttonNamed('Create design system'), 'Create design system');
        const { code, stdout } = await w.done;
        assert.equal(code, 0, stdout);
        assert.match(stdout, /uploaded brand files/);
        assert.equal(indexOf(root).assetGroups.Other.files['mark.png'].name, 'mark.png');
        assert.deepEqual(page.problems, []);
      } finally {
        w.child.kill('SIGTERM');
        await page.close();
      }
    });

    it('edits the rendered brand book, preserves untouched Markdown and recovers an unsaved edit on reload', T, async () => {
      const { root, url } = await ctx.openNew('rich');
      const page = await (await ctx.browser()).load(url, { ready: textIn('Warm paper surfaces') });
      const readme = path.join(root, README);
      const editor = `document.querySelector('[contenteditable=true][aria-label="README.md"]')`;
      try {
        await page.evaluate(`(() => {
          const box = ${editor};
          box.focus();
          const range = document.createRange();
          range.selectNodeContents(box.querySelector('p'));
          const selection = getSelection();
          selection.removeAllRanges(); selection.addRange(range);
          document.execCommand('bold');
        })()`);
        assert.ok(await until(() => /\*\*The design system the smoke test opens\. Warm paper surfaces, one terracotta accent\.\*\*/.test(fs.readFileSync(readme, 'utf8')), 10000), 'formatted text did not reach README.md');
        assert.match(fs.readFileSync(readme, 'utf8'), /^# Smoke System/m);
        await page.cdp('Network.setBlockedURLs', { urls: ['*/_api/publish*'] });
        await page.evaluate(`(() => {
          const range = document.createRange(); range.selectNodeContents((${editor}).querySelector('p')); range.collapse(false);
          const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
          document.execCommand('insertText', false, ' Restored draft.');
        })()`);
        assert.ok(await page.waitFor(textIn('Restored draft.'), 3000));
        await page.cdp('Page.reload', { ignoreCache: true });
        assert.ok(await page.waitFor(textIn('has unsaved edits recovered from this tab'), 10000), 'unsaved work was not offered after reload');
        await page.cdp('Network.setBlockedURLs', { urls: [] });
        await clickOn(page, buttonNamed('Keep mine'), 'Keep mine');
        assert.ok(await until(() => fs.readFileSync(readme, 'utf8').includes('Restored draft.'), 10000));
      } finally {
        await page.close();
      }
    });

    it('unlocks the editor when an invalid creation marker is repaired on disk', T, async () => {
      const { root, url } = await ctx.openNew('marker', (ctx, root) => {
        ctx.spec.make(ctx, root);
        fs.writeFileSync(path.join(root, 'project/design-system.json'), JSON.stringify({ ...indexOf(root), createdOnFiles: true }));
      });
      const page = await (await ctx.browser()).load(url, { ready: textIn('Editing is paused') });
      try {
        assert.equal(await page.evaluate(`document.querySelectorAll('[contenteditable=true]').length`), 0);
        fs.writeFileSync(path.join(root, 'project/design-system.json'), JSON.stringify({ ...indexOf(root), createdOnFiles: { v: 1, at: new Date().toISOString() } }));
        assert.ok(await page.waitFor(`document.querySelector('[contenteditable=true][aria-label="README.md"]')`, 10000));
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });

    it('moves a selection and renames its group with the physical files and group notes', T, async () => {
      const { root, url } = await ctx.openNew('groups', (ctx, root) => {
        ctx.spec.make(ctx, root);
        fs.mkdirSync(path.join(root, 'project/assets/Logos'), { recursive: true });
        fs.mkdirSync(path.join(root, 'project/assets/目标'), { recursive: true });
        fs.writeFileSync(path.join(root, 'project/assets/目标/README.md'), 'Group note');
        for (const file of ['first.png', 'second.png']) fs.writeFileSync(path.join(root, 'project/assets/Logos', file), png([6, 7, 8]));
      });
      const page = await (await ctx.browser()).load(url, { ready: textIn('Warm paper surfaces') });
      try {
        await clickOn(page, `[...document.querySelectorAll('nav button')].find(b => b.textContent.startsWith('Assets'))`, 'Assets');
        await page.evaluate(`(async () => {
          const tiles = [...document.querySelectorAll('figure')].filter(el => /first\\.png|second\\.png/.test(el.innerText));
          for (const [i, tile] of tiles.entries()) {
            tile.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: i > 0 }));
            await new Promise(requestAnimationFrame);
          }
        })()`);
        assert.ok(await page.waitFor(textIn('2 selected'), 5000));
        await page.evaluate(`(() => {
          const select = document.querySelector('[aria-label="Move selected files to group"]');
          select.value = '目标'; select.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        const dir = path.join(root, 'project/assets');
        assert.ok(await until(() => fs.existsSync(path.join(dir, '目标/second.png')), 8000));
        await page.evaluate(`document.querySelector('[aria-label="Rename group 目标"]').click()`);
        await page.evaluate(`document.querySelector('[aria-label="Group name"]').select()`);
        await page.type('Library');
        await page.press('Enter');
        assert.ok(await until(() => fs.existsSync(path.join(dir, 'Library/README.md')), 8000));
        assert.equal(fs.readFileSync(path.join(dir, 'Library/README.md'), 'utf8'), 'Group note');
        assert.deepEqual(fs.readFileSync(path.join(dir, 'Library/first.png')), png([6, 7, 8]));
        assert.ok(indexOf(root).assetGroups.Library);
        assert.ok(!fs.existsSync(path.join(dir, 'Logos/first.png')));
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });

    it('drops a folder on the overview and keeps nested documents readable at their project paths', T, async () => {
      const { root, url } = await ctx.openNew('folder');
      const page = await (await ctx.browser()).load(url, { ready: textIn('Warm paper surfaces') });
      try {
        await page.evaluate(`(() => {
          const file = new File(['Brand guidance'], 'guide.md', { type: 'text/markdown' });
          Object.defineProperty(file, 'webkitRelativePath', { value: '手册/notes/guide.md' });
          const dt = new DataTransfer(); dt.items.add(file);
          document.querySelector('[data-system-section=overview]').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
        })()`);
        const guide = path.join(root, 'project/assets/手册/notes/guide.md');
        assert.ok(await until(() => fs.existsSync(guide), 8000));
        assert.equal(fs.readFileSync(guide, 'utf8'), 'Brand guidance');
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });

    it('files dropped on an asset group are uploaded into it', T, async () => {
      const { root, url } = await ctx.openNew('drop');
      const page = await (await ctx.browser()).load(url, { ready: textIn('Smoke System'), settle: 800 });
      try {
        await clickOn(page, `[...document.querySelectorAll('nav button, nav a, aside button, aside a')].find(b => b.textContent.trim().startsWith('Assets'))`, 'Assets in the sidebar');
        const section = `[...document.querySelectorAll('section')].find(s => s.querySelector('h2')?.textContent.trim().startsWith('Logos'))`;
        assert.ok(await page.waitFor(section, 10000), 'no Logos group on the Assets page');
        const bytes = [...png([4, 5, 6])];
        await page.evaluate(`(() => {
          const dt = new DataTransfer();
          dt.items.add(new File([new Uint8Array(${JSON.stringify(bytes)})], 'Dropped.png', { type: 'image/png' }));
          const target = ${section};
          target.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
          target.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
        })()`);
        let record;
        assert.ok(
          await until(() => (record = Object.values(indexOf(root).assetGroups.Logos.files).find(r => r.name === 'Dropped.png')), 15000),
          `nothing added to Logos: ${JSON.stringify(indexOf(root).assetGroups.Logos)}`,
        );
        assert.equal(record.type, 'image/png');
        assert.match(record.blob, /^[0-9a-f]{32}$/);
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });

    it('a link in the README opens a card that edits and removes it, and saves the Markdown', T, async () => {
      const { root, url } = await ctx.openNew('link-card');
      const readme = path.join(root, README);
      fs.appendFileSync(readme, '\nSee [the guide](https://example.com/guide) first.\n');
      const page = await (await ctx.browser()).load(url, { ready: textIn('See the guide first.') });
      const link = `document.querySelector('[role=textbox] a[data-target]')`;
      const card = `document.querySelector('[data-link-card]')`;
      try {
        await clickOn(page, link, 'the README link');
        assert.ok(await page.waitFor(`${card}?.textContent.includes('example.com/guide')`, 5000), 'no link card at the caret');
        assert.ok(await page.evaluate(`!!${card}.querySelector('button[aria-label="Open link"]')`));
        await clickOn(page, `${card}.querySelector('button[aria-label="Edit link"]')`, 'Edit link');
        assert.ok(await page.waitFor(`document.activeElement?.getAttribute('aria-label') === 'Link address'`, 5000));
        await page.evaluate(`document.activeElement.select()`);
        await page.type('javascript:alert(1)');
        await page.press('Enter');
        assert.ok(await page.waitFor(`${card}?.querySelector('[role=alert]')`, 3000), 'an unsafe address was taken');
        await page.evaluate(`document.activeElement.select()`);
        await page.type('Example.org/new page');
        await page.press('Escape');
        assert.ok(await page.waitFor(`document.activeElement?.getAttribute('role') === 'textbox' && ${card}?.textContent.includes('example.com/guide')`, 5000), 'Escape did not put the address back');
        await clickOn(page, `${card}.querySelector('button[aria-label="Edit link"]')`, 'Edit link');
        await page.evaluate(`document.activeElement.select()`);
        await page.type('example.org/new');
        await page.press('Enter');
        assert.ok(await until(() => fs.readFileSync(readme, 'utf8').includes('See [the guide](https://example.org/new) first.'), 10000), fs.readFileSync(readme, 'utf8'));
        await clickOn(page, link, 'the edited link');
        await clickOn(page, `${card}.querySelector('button[aria-label="Remove link"]')`, 'Remove link');
        assert.ok(await until(() => fs.readFileSync(readme, 'utf8').includes('See the guide first.'), 10000), fs.readFileSync(readme, 'utf8'));
        assert.ok(await page.waitFor(`!${card}`, 3000), 'the card stayed after the link went');
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });

    const linkPage = async (label) => {
      const { root, url } = await ctx.openNew(label);
      const readme = path.join(root, README);
      fs.appendFileSync(readme, '\nSee [the guide](https://example.com/guide) first.\n');
      const page = await (await ctx.browser()).load(url, { ready: textIn('See the guide first.') });
      return { readme, page };
    };
    const readmeLink = `document.querySelector('[role=textbox] a[data-target]')`;
    const linkCard = `document.querySelector('[data-link-card]')`;
    const undoKey = process.platform === 'darwin' ? { meta: true } : { ctrl: true };
    const redoKey = undoKey;

    it('in comment mode a README link opens no link card', T, async (t) => {
      const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
      const workspace = tmpDir('ds-link-comment');
      const root = path.join(workspace, 'system');
      copyFixture('design-system', root);
      fs.appendFileSync(path.join(root, README), '\nSee [the guide](https://example.com/guide) first.\n');
      const previous = process.env.OPEN_ARTIFACTS_HOME;
      process.env.OPEN_ARTIFACTS_HOME = path.join(workspace, 'daemon');
      t.after(() => {
        if (previous === undefined) delete process.env.OPEN_ARTIFACTS_HOME;
        else process.env.OPEN_ARTIFACTS_HOME = previous;
      });
      const daemon = await startDaemon({ port: 0, quiet: true, builtinTypesDir: ctx.work });
      const browser = await ctx.browser();
      let page;
      // The editor runs in the Shell's frame: put the caret at the end of the link there.
      const caretInLink = `(() => { const link = ${readmeLink}; if (!link) return null; const box = link.closest('[role=textbox]'); box.focus(); const range = document.createRange(); range.selectNodeContents(link); range.collapse(false); getSelection().removeAllRanges(); getSelection().addRange(range); return true; })()`;
      try {
        const artifact = await daemon.tools.call('Artifact', { action: 'adopt', folder: root, type_url: 'open-artifacts://type/design-system' }, { harness: 'cli', session: null, workspace });
        page = await browser.load(artifact.view_url, { ready: "document.querySelector('[data-comments-button]')" });
        assert.ok(await page.waitFor(readmeLink, 10000), 'no README link');
        const shellButton = "document.querySelector('[data-comments-button] button')";
        await clickOn(page, shellButton, 'Comments');
        assert.ok(await page.waitFor("document.querySelector('main[data-commenting]')", 5000), 'comment mode did not start');
        assert.ok((await page.evaluateAll(caretInLink)).includes(true));
        await new Promise(resolve => setTimeout(resolve, 500));
        assert.ok(!(await page.evaluateAll(`!!${linkCard}`)).includes(true), 'a link card showed in comment mode');
        await clickOn(page, shellButton, 'Comments');
        assert.ok(await page.waitFor("document.querySelector('.ds-pages') && !document.querySelector('main[data-commenting]')", 5000));
        assert.ok((await page.evaluateAll(caretInLink)).includes(true));
        assert.ok(await page.waitFor(linkCard, 5000), 'no link card after comment mode ended');
      } finally {
        await page?.close();
        daemon.close();
      }
    });

    it('undo puts back a link address changed in the card, and redo makes the change again', T, async () => {
      const { readme, page } = await linkPage('link-undo');
      try {
        await clickOn(page, readmeLink, 'the README link');
        assert.ok(await page.waitFor(linkCard, 5000), 'no link card');
        await clickOn(page, `${linkCard}.querySelector('button[aria-label="Edit link"]')`, 'Edit link');
        assert.ok(await page.waitFor(`document.activeElement?.getAttribute('aria-label') === 'Link address'`, 5000));
        await page.evaluate(`document.activeElement.select()`);
        await page.type('example.org/new');
        await page.press('Enter');
        assert.ok(await until(() => fs.readFileSync(readme, 'utf8').includes('(https://example.org/new)'), 10000), fs.readFileSync(readme, 'utf8'));
        assert.ok(await page.waitFor(`document.activeElement?.getAttribute('role') === 'textbox'`, 3000), 'the text did not get focus back');
        await page.press('z', undoKey);
        assert.ok(await until(() => fs.readFileSync(readme, 'utf8').includes('See [the guide](https://example.com/guide) first.'), 10000), fs.readFileSync(readme, 'utf8'));
        // The card shows again for the restored address.
        assert.ok(await page.waitFor(linkCard, 3000), 'no link card after undo');
        await page.press('z', { ...redoKey, shift: true });
        assert.ok(await until(() => fs.readFileSync(readme, 'utf8').includes('(https://example.org/new)'), 10000), `redo: ${fs.readFileSync(readme, 'utf8')}`);
        assert.ok(await page.waitFor(`${linkCard}?.textContent.includes('example.org/new')`, 3000), 'the card shows the redone address');
        await page.press('z', undoKey);
        assert.ok(await until(() => fs.readFileSync(readme, 'utf8').includes('See [the guide](https://example.com/guide) first.'), 10000), `undo after redo: ${fs.readFileSync(readme, 'utf8')}`);
        assert.ok(await page.waitFor(linkCard, 3000), 'no link card after the second undo');
        await clickOn(page, `${linkCard}.querySelector('button[aria-label="Remove link"]')`, 'Remove link');
        assert.ok(await until(() => fs.readFileSync(readme, 'utf8').includes('See the guide first.'), 10000), fs.readFileSync(readme, 'utf8'));
        await page.press('z', undoKey);
        assert.ok(await until(() => fs.readFileSync(readme, 'utf8').includes('See [the guide](https://example.com/guide) first.'), 10000), `undo after Remove: ${fs.readFileSync(readme, 'utf8')}`);
        await page.press('z', { ...redoKey, shift: true });
        assert.ok(await until(() => fs.readFileSync(readme, 'utf8').includes('See the guide first.'), 10000), `redo of Remove: ${fs.readFileSync(readme, 'utf8')}`);
        assert.ok(await page.waitFor(`!${linkCard}`, 3000), 'the card stayed after the redone Remove');
        await page.press('z', undoKey);
        assert.ok(await until(() => fs.readFileSync(readme, 'utf8').includes('See [the guide](https://example.com/guide) first.'), 10000), `undo of the redone Remove: ${fs.readFileSync(readme, 'utf8')}`);
        // Typing ends the card's undo: redo has nothing left to make again.
        await page.type('!');
        await page.press('z', { ...redoKey, shift: true });
        await new Promise(resolve => setTimeout(resolve, 600));
        assert.ok(await until(() => /See \[the guide!?\]\(https:\/\/example\.com\/guide\)!? first\./.test(fs.readFileSync(readme, 'utf8')) && fs.readFileSync(readme, 'utf8').includes('!'), 10000), `redo after typing: ${fs.readFileSync(readme, 'utf8')}`);
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });

    it('a modifier click on a link while editing opens it', T, async () => {
      const { page } = await linkPage('link-open');
      try {
        await page.evaluate(`window.opened = []; window.open = (href) => { window.opened.push(href); return null; };`);
        const middle = `(() => { const r = ${readmeLink}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`;
        let at = await page.evaluate(middle);
        await page.click(at.x, at.y);
        assert.ok(await page.waitFor(linkCard, 5000));
        assert.deepEqual(await page.evaluate('window.opened'), [], 'a plain click opened the link');
        // The format bar shows above the text once it is being edited, so the link moved.
        at = await page.evaluate(middle);
        await page.click(at.x, at.y, undoKey);
        assert.ok(await page.waitFor(`window.opened.length === 1`, 3000), 'the modifier click did not open the link');
        assert.equal(await page.evaluate('window.opened[0]'), 'https://example.com/guide');
      } finally {
        await page.close();
      }
    });

    it('a typed color previews in the picker, and Escape puts the color back without saving', T, async () => {
      const { root, url } = await ctx.openNew('picker-draft');
      const tokens = path.join(root, 'project', 'tokens.json');
      const page = await (await ctx.browser()).load(url, { ready: `document.querySelector('button[aria-label^="ink in light"]')` });
      const swatch = `document.querySelector('input[aria-label="Color value"]')?.previousElementSibling?.style.background ?? ''`;
      try {
        await page.evaluate(`document.querySelector('button[aria-label^="ink in light"]').scrollIntoView({ block: 'center' })`);
        await clickOn(page, `document.querySelector('button[aria-label^="ink in light"]')`, 'the ink swatch');
        assert.ok(await page.waitFor(`document.querySelector('input[aria-label="Color value"]')`, 5000), 'no color picker');
        const before = fs.readFileSync(tokens, 'utf8');
        const shown = await page.evaluate(swatch);
        await page.evaluate(`(() => { const input = document.querySelector('input[aria-label="Color value"]'); input.focus(); input.select(); })()`);
        await page.type('00ff00');
        assert.ok(await page.waitFor(`(${swatch}).includes('rgb(0, 255, 0)')`, 3000), 'the typed color did not preview');
        await page.press('Escape');
        await new Promise(resolve => setTimeout(resolve, 600));
        assert.equal(fs.readFileSync(tokens, 'utf8'), before, 'Escape saved the draft');
        if (!(await page.evaluate(`!!document.querySelector('input[aria-label="Color value"]')`))) {
          await clickOn(page, `document.querySelector('button[aria-label^="ink in light"]')`, 'the ink swatch again');
        }
        assert.ok(await page.waitFor(`(${swatch}) === ${JSON.stringify(shown)}`, 3000), `Escape did not restore the picker: ${shown} → ${await page.evaluate(swatch)}`);
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });

    it('the Enter that picks an input method candidate does not add the color group', T, async () => {
      const { root, url } = await ctx.openNew('ime-enter');
      const tokens = path.join(root, 'project', 'tokens.json');
      const field = `document.querySelector('input[placeholder="Name, e.g. brand"]')`;
      const page = await (await ctx.browser()).load(url, { ready: `[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Add color group')` });
      try {
        await clickOn(page, `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Add color group')`, 'Add color group');
        assert.ok(await page.waitFor(`document.activeElement === ${field}`, 5000), 'the name field did not take focus');
        const before = fs.readFileSync(tokens, 'utf8');
        await page.type('brand');
        // Safari's confirming Enter: key Enter, key code 229, isComposing already false.
        await page.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 229 });
        await page.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 229 });
        await new Promise(resolve => setTimeout(resolve, 600));
        assert.equal(fs.readFileSync(tokens, 'utf8'), before, 'the input method Enter added the group');
        assert.ok(await page.evaluate(`${field} !== null`), 'the input method Enter closed the dialog');
        await page.press('Enter');
        assert.ok(await until(() => fs.readFileSync(tokens, 'utf8') !== before, 8000), 'a plain Enter did not add the group');
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });

    it('an asset tile gets a dark or light backdrop when its mark needs one', T, async () => {
      const svg = fill => `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40"><rect x="10" y="10" width="20" height="20" fill="${fill}"/></svg>`;
      const { url } = await ctx.openNew('asset-tone', (c, dir) => {
        copyFixture('design-system', dir);
        const logos = path.join(dir, 'project/assets/Logos');
        fs.mkdirSync(logos, { recursive: true });
        fs.writeFileSync(path.join(logos, 'logo-white.svg'), svg('#ffffff'));
        fs.writeFileSync(path.join(logos, 'logo-on-light.svg'), svg('#ffffff'));
        fs.writeFileSync(path.join(logos, 'mark.svg'), svg('#fdfdfd'));
        fs.writeFileSync(path.join(logos, 'ink.svg'), svg('#111111'));
        fs.writeFileSync(path.join(logos, 'photo.png'), png([250, 250, 250]));
      });
      const page = await (await ctx.browser()).load(url, { ready: textIn('Warm paper surfaces') });
      const tones = `Object.fromEntries([...document.querySelectorAll('figure')].map(tile => [tile.querySelector('img')?.alt, tile.firstElementChild?.dataset.tone ?? 'page']))`;
      try {
        await clickOn(page, `[...document.querySelectorAll('nav button')].find(b => b.textContent.startsWith('Assets'))`, 'Assets');
        const want = { 'logo-white.svg': 'dark', 'logo-on-light.svg': 'light', 'mark.svg': 'dark', 'ink.svg': 'light', 'photo.png': 'page' };
        const matches = `(() => { const got = ${tones}; return ${JSON.stringify(Object.entries(want))}.every(([name, tone]) => got[name] === tone); })()`;
        assert.ok(await page.waitFor(matches, 8000), JSON.stringify(await page.evaluate(tones)));
        await page.evaluate(`[...document.querySelectorAll('figure')].find(tile => tile.innerText.startsWith('mark.svg')).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
        assert.ok(await page.waitFor(`document.querySelector('aside[aria-label="Details of mark.svg"] [data-tone="dark"]')`, 5000), 'the details preview kept the page backdrop');
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });

    it('an asset changed in place shows its new picture, backdrop and pixel size, and Files the new picture', T, async () => {
      const svg = (size, fill) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 40 40"><rect x="10" y="10" width="20" height="20" fill="${fill}"/></svg>`;
      const { root, url } = await ctx.openNew('asset-changed', (c, dir) => {
        copyFixture('design-system', dir);
        const logos = path.join(dir, 'project/assets/Logos');
        fs.mkdirSync(logos, { recursive: true });
        fs.writeFileSync(path.join(logos, 'mark.svg'), svg(40, '#fdfdfd'));
        fs.writeFileSync(path.join(logos, 'photo.png'), png([9, 8, 7], { width: 80, height: 80 }));
      });
      const mark = path.join(root, 'project/assets/Logos/mark.svg');
      const page = await (await ctx.browser()).load(url, { ready: textIn('Warm paper surfaces') });
      const tile = `[...document.querySelectorAll('figure')].find(tile => tile.innerText.startsWith('mark.svg'))`;
      const details = `document.querySelector('aside[aria-label="Details of mark.svg"]')`;
      // What each preview shows: its picture's own width, and the backdrop picked for it.
      const shown = `[${tile}, ${details}].map(box => [box?.querySelector('img')?.naturalWidth, box?.querySelector('[data-tone]')?.dataset.tone].join()).join(' | ')`;
      try {
        await clickOn(page, `[...document.querySelectorAll('nav button')].find(b => b.textContent.startsWith('Assets'))`, 'Assets');
        assert.ok(await page.waitFor(tile, 8000), 'no tile');
        await page.evaluate(`${tile}.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
        assert.ok(await page.waitFor(`${shown} === '40,dark | 40,dark'`, 8000), await page.evaluate(shown));
        fs.writeFileSync(mark, svg(80, '#111111'));
        assert.ok(await page.waitFor(`${shown} === '80,light | 80,light'`, 8000), `after the change: ${await page.evaluate(shown)}`);
        assert.ok(await page.evaluate(`${details}.innerText.includes('80 × 80')`), 'the details give the old size in pixels');

        await clickOn(page, `[...document.querySelectorAll('nav button')].find(b => b.textContent.startsWith('Files'))`, 'Files');
        for (const name of ['assets', 'Logos', 'photo.png']) await clickOn(page, `[...document.querySelectorAll('nav[aria-label="Project files"] button')].find(b => b.textContent === '${name}')`, name);
        const width = `document.querySelector('img[alt="assets/Logos/photo.png"]')?.naturalWidth`;
        assert.ok(await page.waitFor(`${width} === 80`, 8000), 'Files shows no picture');
        fs.writeFileSync(path.join(root, 'project/assets/Logos/photo.png'), png([9, 8, 7], { width: 60, height: 60 }));
        assert.ok(await page.waitFor(`${width} === 60`, 8000), 'Files kept the old picture');
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });

    it('Command/Ctrl-S in a field saves what was typed without leaving the field, on any keyboard layout', T, async () => {
      const { root, url } = await ctx.openNew('save-typed');
      const tokens = path.join(root, 'project', 'tokens.json');
      const field = `document.querySelector('input[aria-label^="ink value in"]')`;
      const mod = process.platform === 'darwin' ? { meta: true } : { ctrl: true };
      const page = await (await ctx.browser()).load(url, { ready: field });
      try {
        await page.evaluate(`(() => { const input = ${field}; input.scrollIntoView({ block: 'center' }); input.focus(); input.select(); })()`);
        await page.type('#123456');
        await page.press('s', mod);
        assert.ok(await until(() => fs.readFileSync(tokens, 'utf8').includes('#123456'), 8000), 'the typed value was not saved');
        assert.equal(await page.evaluate(`document.activeElement === ${field}`), true, 'the field lost focus');
        await page.evaluate(`${field}.select()`);
        await page.type('#654321');
        // A Russian layout: the S key types "ы".
        const key = { key: 'ы', code: 'KeyS', windowsVirtualKeyCode: 83, modifiers: mod.meta ? 4 : 2 };
        await page.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key });
        await page.cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
        assert.ok(await until(() => fs.readFileSync(tokens, 'utf8').includes('#654321'), 8000), 'the non-Latin S did not save');
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });

    it('moves focus between a chosen section and navigation with the keyboard', T, async () => {
      const { url } = await ctx.openNew('section-focus-shortcut');
      const page = await (await ctx.browser()).load(url, { ready: textIn('Warm paper surfaces') });
      const colors = `[...document.querySelectorAll('[data-ds-nav] button')].find(b => b.textContent.startsWith('Colors'))`;
      const chosen = `document.activeElement?.getAttribute('data-system-section') === 'colors'`;
      const back = `document.activeElement === ${colors}`;
      try {
        await page.evaluate(`(${colors}).focus()`);
        await page.press('Enter');
        assert.ok(await page.waitFor(chosen), 'Enter focuses the chosen section');
        const meta = await page.evaluate(`/Mac/.test(navigator.platform)`);
        const f6 = { key: 'F6', code: 'F6', windowsVirtualKeyCode: 117, modifiers: meta ? 4 : 2 };
        const jump = async () => {
          await page.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...f6 });
          await page.cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...f6 });
        };
        await jump();
        assert.ok(await page.waitFor(back), 'F6 returns to the current navigation item');
        await jump();
        assert.ok(await page.waitFor(chosen), 'F6 moves back to the selected section');
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
    });

    it('a component preview cannot take focus from the page before it is used', T, async () => {
      const { root, url } = await ctx.openNew('preview-focus');
      const dir = path.join(root, 'project', 'components', 'Grabby');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'preview.html'), '<!-- @dsCard group="Inputs" height=80 -->\n<input id="grab"><dialog id="pop"><button>Close</button></dialog><script>window.tries = 0; setInterval(function () { window.tries++; document.getElementById("grab").focus(); if (window.tries === 10) document.getElementById("pop").showModal(); }, 40);</script>\n');
      const page = await (await ctx.browser()).load(url, { ready: textIn('Warm paper surfaces') });
      const frame = `document.querySelector('iframe[title="Grabby preview"]')`;
      try {
        await clickOn(page, `[...document.querySelectorAll('nav button')].find(b => b.textContent.startsWith('Components'))`, 'Components');
        assert.ok(await page.waitFor(`${frame}?.contentWindow?.tries > 0`, 10000), 'the preview never ran');
        await page.evaluate(`(() => { const field = document.createElement('input'); field.id = 'typing-here'; document.body.append(field); field.focus(); })()`);
        const tries = await page.evaluate(`${frame}.contentWindow.tries`);
        assert.ok(await page.waitFor(`${frame}.contentWindow.tries > ${tries + 5}`, 5000));
        assert.ok(await page.waitFor(`${frame}.contentWindow.tries > 12`, 5000));
        assert.equal(await page.evaluate(`document.activeElement?.id`), 'typing-here', 'the preview took focus');
        assert.equal(await page.evaluate(`${frame}.contentDocument.getElementById('pop').open`), true, 'the dialog did not show');
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });

    it('Escape typed outside a font picker open in a dialog closes the picker, and the next Escape the dialog', T, async () => {
      const { url } = await ctx.openNew('dialog-escape');
      const page = await (await ctx.browser()).load(url, { ready: textIn('Warm paper surfaces') });
      const dialog = `!!document.querySelector('[role=dialog] input[placeholder^="Name, e.g. Display"]')`;
      const picker = `!!document.querySelector('[aria-label="Font of the set fonts"]')`;
      const openPicker = async () => {
        await clickOn(page, `document.querySelector('[role=dialog] [aria-label^="Font of the set:"]')`, 'the font picker');
        assert.ok(await page.waitFor(picker, 5000), 'the font picker did not open');
      };
      try {
        await clickOn(page, `[...document.querySelectorAll('nav button')].find(b => b.textContent.startsWith('Typography'))`, 'Typography');
        await clickOn(page, `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Add type set')`, 'Add type set');
        assert.ok(await page.waitFor(dialog, 5000), 'no dialog');
        // The focus back in the dialog's name field while the picker stays open.
        await openPicker();
        await page.evaluate(`document.querySelector('[role=dialog] input[placeholder^="Name, e.g. Display"]').focus()`);
        await page.press('Escape');
        assert.ok(await page.waitFor(`!(${picker})`, 3000), 'the picker stayed open');
        assert.equal(await page.evaluate(dialog), true, 'Escape closed the dialog with the picker');
        // The focus on the page itself.
        await openPicker();
        await page.evaluate(`document.activeElement.blur()`);
        await page.press('Escape');
        assert.ok(await page.waitFor(`!(${picker})`, 3000), 'the picker stayed open');
        assert.equal(await page.evaluate(dialog), true, 'Escape closed the dialog with the picker');
        await page.press('Escape');
        assert.ok(await page.waitFor(`!(${dialog})`, 3000), 'the next Escape left the dialog open');
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });

    it('a number field that takes no negative numbers drops a typed minus sign and says so', T, async () => {
      const { root, url } = await ctx.openNew('number-minus', (c, dir) => {
        copyFixture('design-system', dir);
        const file = path.join(dir, 'project', 'tokens.json');
        const tokens = JSON.parse(fs.readFileSync(file, 'utf8'));
        tokens.shadow = { tokens: [{ name: 'shadow-sm', value: '0 1px 2px #00000033', usage: 'Cards.' }] };
        fs.writeFileSync(file, JSON.stringify(tokens));
      });
      const file = path.join(root, 'project', 'tokens.json');
      const saved = () => JSON.parse(fs.readFileSync(file, 'utf8')).shadow.tokens[0].value;
      const page = await (await ctx.browser()).load(url, { ready: `document.querySelector('button[aria-label^="Edit shadow-sm"]')` });
      const blur = `document.querySelector('input[aria-label="Shadow 1 blur"]')`;
      const said = `[...document.querySelectorAll('[aria-live="polite"]')].map(region => region.textContent).join(' | ')`;
      try {
        await page.evaluate(`document.querySelector('button[aria-label^="Edit shadow-sm"]').scrollIntoView({ block: 'center' })`);
        await clickOn(page, `document.querySelector('button[aria-label^="Edit shadow-sm"]')`, 'the shadow');
        assert.ok(await page.waitFor(blur, 5000), 'no shadow editor');
        await page.evaluate(`(() => { const input = ${blur}; input.focus(); input.select(); })()`);
        await page.type('-7');
        await page.press('Enter');
        assert.ok(await until(() => /^0(?:px)? 1px 7px /.test(saved()), 10000), `saved ${saved()}`);
        assert.ok(await page.waitFor(`(${said}).includes('Minus sign ignored. Shadow 1 blur doesn’t take negative numbers.')`, 3000), `said: ${await page.evaluate(said)}`);
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });

    it('a shadow field takes a number in px and refuses another unit, saying so', T, async () => {
      const { root, url } = await ctx.openNew('shadow-px', (c, dir) => {
        copyFixture('design-system', dir);
        const file = path.join(dir, 'project', 'tokens.json');
        const tokens = JSON.parse(fs.readFileSync(file, 'utf8'));
        tokens.shadow = { tokens: [{ name: 'shadow-sm', value: '0 1px 2px #00000033', usage: 'Cards.' }] };
        fs.writeFileSync(file, JSON.stringify(tokens));
      });
      const file = path.join(root, 'project', 'tokens.json');
      const saved = () => JSON.parse(fs.readFileSync(file, 'utf8')).shadow.tokens[0].value;
      const page = await (await ctx.browser()).load(url, { ready: `document.querySelector('button[aria-label^="Edit shadow-sm"]')` });
      const blur = `document.querySelector('input[aria-label="Shadow 1 blur"]')`;
      const said = `[...document.querySelectorAll('[aria-live="polite"]')].map(region => region.textContent).join(' | ')`;
      const enter = async (text) => {
        await page.evaluate(`(() => { const input = ${blur}; input.focus(); input.select(); })()`);
        await page.type(text);
        await page.press('Enter');
      };
      try {
        await page.evaluate(`document.querySelector('button[aria-label^="Edit shadow-sm"]').scrollIntoView({ block: 'center' })`);
        await clickOn(page, `document.querySelector('button[aria-label^="Edit shadow-sm"]')`, 'the shadow');
        assert.ok(await page.waitFor(blur, 5000), 'no shadow editor');
        await enter('10px');
        assert.ok(await until(() => /^0(?:px)? 1px 10px /.test(saved()), 10000), `saved ${saved()}`);
        await enter('3em');
        assert.ok(await page.waitFor(`(${said}).includes('Nothing changed. Shadow 1 blur takes a number in px.')`, 3000), `said: ${await page.evaluate(said)}`);
        assert.equal(await page.evaluate(`${blur}.value`), '10');
        assert.match(saved(), /^0(?:px)? 1px 10px /);
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });

    it('a shadow of one theme is offered that theme’s colors', T, async () => {
      const { root, url } = await ctx.openNew('shadow-theme-colors', (c, dir) => {
        copyFixture('design-system', dir);
        const file = path.join(dir, 'project', 'tokens.json');
        const tokens = JSON.parse(fs.readFileSync(file, 'utf8'));
        tokens.color = {
          themes: [{ id: 'light', name: 'Light' }, { id: 'dark', name: 'Dark' }],
          tokens: [{ name: 'glow', value: { light: '#cc2222', dark: '#22aa55' } }, { name: 'edge', value: '#123456' }, { name: 'halo', value: '{glow}' }],
        };
        tokens.shadow = { tokens: [{ name: 'shadow-sm', value: { light: '0 1px 2px #00000033', dark: '0 1px 2px #ffffff33' } }] };
        fs.writeFileSync(file, JSON.stringify(tokens));
      });
      const file = path.join(root, 'project', 'tokens.json');
      const saved = () => JSON.parse(fs.readFileSync(file, 'utf8')).shadow.tokens[0].value;
      const page = await (await ctx.browser()).load(url, { ready: `document.querySelectorAll('button[aria-label="Edit shadow-sm"]').length === 2` });
      const swatch = name => `[...document.querySelectorAll('button[data-swatch]')].find(el => el.title === ${JSON.stringify(name)})`;
      const wanted = { light: { glow: 'rgb(204, 34, 34)', edge: 'rgb(18, 52, 86)', halo: 'rgb(204, 34, 34)' }, dark: { glow: 'rgb(34, 170, 85)', edge: 'rgb(18, 52, 86)', halo: 'rgb(34, 170, 85)' } };
      try {
        for (const [at, theme] of ['light', 'dark'].entries()) {
          const edit = `document.querySelectorAll('button[aria-label="Edit shadow-sm"]')[${at}]`;
          await page.evaluate(`${edit}.scrollIntoView({ block: 'center' })`);
          await clickOn(page, edit, `the ${theme} shadow`);
          await clickOn(page, `document.querySelector('button[aria-label^="Shadow 1 color"]')`, 'its color');
          assert.ok(await page.waitFor(swatch('glow'), 5000), 'no swatches');
          const offered = await page.evaluate(`Object.fromEntries(['glow', 'edge', 'halo'].map(name => [name, [...document.querySelectorAll('button[data-swatch]')].find(el => el.title === name)?.style.backgroundImage.match(/rgb\\([^)]*\\)/)?.[0]]))`);
          assert.deepEqual(offered, wanted[theme], `the colors offered in ${theme}`);
          await clickOn(page, swatch('glow'), 'glow');
          const hex = { light: '#cc2222', dark: '#22aa55' }[theme];
          assert.ok(await until(() => saved()[theme].includes(hex), 10000), `saved ${JSON.stringify(saved())}`);
          for (let open = 2; open > 0; open--) await page.press('Escape');
          assert.ok(await page.waitFor(`!document.querySelector('button[data-swatch], [aria-label="Layers of shadow-sm"]')`, 5000), 'the editor closed');
        }
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });

    it('a unitless line height above 4 is kept at 4, and the field says so', T, async () => {
      const { root, url } = await ctx.openNew('line-height-max');
      const file = path.join(root, 'project', 'tokens.json');
      const saved = () => JSON.parse(fs.readFileSync(file, 'utf8')).type.groups[0].styles[0].lineHeight;
      const page = await (await ctx.browser()).load(url, { ready: textIn('Warm paper surfaces') });
      const field = `[...document.querySelectorAll('label')].find(l => l.firstElementChild?.textContent === 'Line height')?.querySelector('input')`;
      const said = `[...document.querySelectorAll('[aria-live="polite"]')].map(region => region.textContent).join(' | ')`;
      try {
        await clickOn(page, `[...document.querySelectorAll('nav button')].find(b => b.textContent.startsWith('Typography'))`, 'Typography');
        assert.ok(await page.waitFor(`!!(${field})`, 5000), 'no line height field');
        await page.evaluate(`(() => { const input = ${field}; input.focus(); input.select(); })()`);
        await page.type('10');
        await page.press('Enter');
        assert.ok(await until(() => saved() === 4, 10000), `saved ${saved()}`);
        assert.ok(await page.waitFor(`(${said}).includes('Changed to 4. Line height can’t go higher.')`, 3000), `said: ${await page.evaluate(said)}`);
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });

    it('starting a scrub commits the number typed into another field first', T, async () => {
      const { root, url } = await ctx.openNew('scrub-commit', (c, dir) => {
        copyFixture('design-system', dir);
        const file = path.join(dir, 'project', 'tokens.json');
        const tokens = JSON.parse(fs.readFileSync(file, 'utf8'));
        tokens.shadow = { tokens: [{ name: 'shadow-sm', value: '0 1px 2px #00000033', usage: 'Cards.' }] };
        fs.writeFileSync(file, JSON.stringify(tokens));
      });
      const file = path.join(root, 'project', 'tokens.json');
      const saved = () => JSON.parse(fs.readFileSync(file, 'utf8')).shadow.tokens[0].value;
      const page = await (await ctx.browser()).load(url, { ready: `document.querySelector('button[aria-label^="Edit shadow-sm"]')` });
      const blur = `document.querySelector('input[aria-label="Shadow 1 blur"]')`;
      const spread = `document.querySelector('[data-scrub-for="' + document.querySelector('input[aria-label="Shadow 1 spread"]').id + '"]')`;
      try {
        await page.evaluate(`document.querySelector('button[aria-label^="Edit shadow-sm"]').scrollIntoView({ block: 'center' })`);
        await clickOn(page, `document.querySelector('button[aria-label^="Edit shadow-sm"]')`, 'the shadow');
        assert.ok(await page.waitFor(blur, 5000), 'no shadow editor');
        await page.evaluate(`(() => { const input = ${blur}; input.focus(); input.select(); })()`);
        await page.type('9');
        const at = await page.evaluate(`(() => { const r = ${spread}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
        await page.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
        await page.cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'left', buttons: 1, clickCount: 1 });
        for (let step = 1; step <= 5; step++) await page.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x + step * 4, y: at.y, button: 'left', buttons: 1 });
        await page.cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x + 20, y: at.y, button: 'left', buttons: 0, clickCount: 1 });
        assert.ok(await until(() => /^0(?:px)? 1px 9px [1-9]\d*px /.test(saved()), 10000), `saved ${saved()}`);
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    });
  },
});
