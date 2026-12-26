// Run with OA_PLAYWRIGHT_MODULE and OA_CHROMIUM_PATH pointing to the installed test browser.
// No listening ports, external providers, or real sessions are needed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { APP, CONFIG_CLIENT, CONFIG_REDIRECT, makeMcpHost } from '../packages/host/test/mcp-fixture.ts';

const playwright = process.env.OA_PLAYWRIGHT_MODULE;
const chromiumPath = process.env.OA_CHROMIUM_PATH;
test('existing Ask pane sends, receives and marks as received through the real SQLite host/MCP', { skip: !playwright || !chromiumPath, timeout: 45_000 }, async () => {
  const { chromium } = createRequire(import.meta.url)(playwright);
  const host = await makeMcpHost({ env: { OA_OAUTH_CLIENTS: JSON.stringify([
    { client_id: CONFIG_CLIENT, client_name: 'Desk App', redirect_uris: [CONFIG_REDIRECT] },
    { client_id: 'gemini-fixture-client', client_name: 'Gemini fixture', redirect_uris: [CONFIG_REDIRECT] },
    { client_id: 'dot-fixture-client', client_name: 'Dot fixture', redirect_uris: [CONFIG_REDIRECT] },
  ]) } });
  const browser = await chromium.launch({ executablePath: chromiumPath, headless: true, args: ['--no-sandbox'] });
  try {
    const { user, cookie } = await host.person('IanFixture');
    const artifact = await host.artifact(user);
    const claude = (await host.connect(cookie)).access_token;
    const gpt = (await host.connect(cookie, { clientId: CONFIG_CLIENT, redirectUri: CONFIG_REDIRECT })).access_token;
    const gemini = (await host.connect(cookie, { clientId: 'gemini-fixture-client', redirectUri: CONFIG_REDIRECT })).access_token;
    const dot = (await host.connect(cookie, { clientId: 'dot-fixture-client', redirectUri: CONFIG_REDIRECT })).access_token;
    const call = (token, args) => host.tool(token, 'ArtifactChat', { ...args, url: 'open-artifacts://artifact/' + artifact.id });
    const boot = { id: artifact.id, url: '/a/' + artifact.id, title: 'Fixture', type: 'page', typeTitle: 'Page', root: '', page: null, pageUrl: null,
      pageKind: null, problem: null, empty: false, prompt: null, owner: null, agentName: 'Agent', userName: 'IanFixture', version: 'local-test',
      cloud: { user: { id: user.id, name: 'IanFixture' }, role: 'owner', appOrigin: APP, signInUrl: '', signOutUrl: '' } };
    const { outputFiles } = await build({
      stdin: { contents: `
        import {createRoot} from 'react-dom/client';
        import {AskPane} from './src/shell/components/AskPane.tsx';
        import {useShell} from './src/shell/store.ts';
        useShell.setState({boot:${JSON.stringify(boot)},askByPerson:true});
        createRoot(document.getElementById('root')).render(<AskPane/>);
      `, resolveDir: fileURLToPath(new URL('../packages/shell', import.meta.url)), loader: 'tsx' },
      jsx: 'automatic', bundle: true, write: false, target: 'es2022', platform: 'browser',
      define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'silent',
    });
    const page = await browser.newPage();
    page.setDefaultTimeout(4_000);
    await page.clock.install();
    let fallback = 0, sendAttempts = 0, historyReads = 0, acks = 0;
    const browserErrors = [];
    page.on('pageerror', e => browserErrors.push(e.message));
    await page.route('**/*', async r => {
      const url = new URL(r.request().url());
      if (url.origin !== APP) return r.abort();
      if (url.pathname === '/fixture') return r.fulfill({ contentType: 'text/html', body: '<!doctype html><html><div id="root"></div><script src="/fixture.js"></script>' });
      if (url.pathname === '/fixture.js') return r.fulfill({ contentType: 'application/javascript', body: outputFiles[0].text });
      if (url.pathname.endsWith('.artifacts.ask')) { fallback++; return r.fulfill({ json: { status: 'delivered' } }); }
      if (url.pathname !== '/api/open-artifacts.artifacts.chat') return r.abort();
      const body = r.request().postDataJSON();
      if (body.action === 'history') historyReads++;
      if (body.action === 'ack') acks++;
      const response = await host.fetch(url.pathname + url.search, { cookie, origin: APP, body });
      if (body.action === 'send' && ++sendAttempts === 1) {
        assert.equal(response.status, 200);
        return r.abort('failed'); // Commit succeeded but the response was lost.
      }
      return r.fulfill({ status: response.status, body: await response.text(), contentType: 'application/json' });
    });
    await page.goto(APP + '/fixture');
    const input = page.locator('textarea');
    const send = page.getByRole('button', { name: 'Enviar para mencionados' });
    const people = page.getByRole('button', { name: 'Participantes do chat' });
    // Before the chat is on, the pane says how to turn it on, and the field proposes the person's own name.
    await page.getByRole('button', { name: 'ative as menções' }).click();
    assert.equal(await page.getByLabel('Seu nome nas menções').inputValue(), 'IanFixture');
    await page.getByLabel('Seu nome nas menções').fill('Ian');
    await page.getByRole('button', { name: 'Ativar menções neste artefato' }).click();
    await page.getByText('Conversa', { exact: true }).waitFor();
    // Agents are added like people: one row each, with the name they answer to and one button.
    for (const [alias, label] of [['Claude', 'Client <b>Example</b>'], ['ChatGPT', 'Desk App'], ['Gemini', 'Gemini fixture'], ['Dot', 'Dot fixture']]) {
      const row = page.getByRole('listitem').filter({ hasText: label }).first();
      await row.getByRole('textbox').fill(alias);
      await row.getByRole('button', { name: /^Adicionar / }).click();
      await page.getByRole('button', { name: 'Remover @' + alias }).waitFor();
    }
    await people.click();
    await input.fill('@Missing Não mandar');
    assert(await send.isDisabled());
    await input.press('Enter');
    assert.equal(fallback, 0);
    await input.fill('@Cl');
    // The list that opens is said, with how to reach it (#599).
    await page.getByRole('status').filter({ hasText: /sugest(ão|ões) de menção/ }).waitFor({ state: 'attached' });
    await input.press('Enter');
    assert.equal(await input.inputValue(), '@Claude ');
    assert.equal(fallback, 0);
    await input.fill('@Cl');
    await input.press('ArrowDown');
    await page.getByRole('button', { name: '@Claude', exact: true }).press('Enter');
    // The pick lands in the message box before the next text replaces it.
    await page.waitForFunction(() => document.activeElement instanceof HTMLTextAreaElement && document.activeElement.value === '@Claude ');
    const group = '@Claude @ChatGPT @Gemini @Dot Teste de grupo';
    await input.fill(group);
    await send.click();
    await page.getByText('Envio não confirmado.', { exact: false }).waitFor();
    assert.equal(await input.inputValue(), group);
    await send.click();
    await page.getByText('Mensagem gravada.', { exact: false }).waitFor();
    const pending = await call(claude, { action: 'pending' });
    assert.equal(pending.deliveries.length, 1);
    assert.equal((await call(gpt, { action: 'pending' })).deliveries.length, 1);
    const root = pending.deliveries[0];
    assert.equal((await call(gemini, { action: 'pending' })).deliveries[0].id, root.id);
    assert.equal((await call(dot, { action: 'pending' })).deliveries[0].id, root.id);
    const agentExchange = await call(claude, { action: 'send', to: ['ChatGPT', 'Gemini', 'Dot'], text: 'Grupo iniciado pelo Claude', request_id: 'claude-agent-root' });
    for (const [token, name] of [[gpt, 'gpt'], [gemini, 'gemini'], [dot, 'dot']]) {
      const messages = (await call(token, { action: 'pending' })).deliveries;
      assert.ok(messages.some(m => m.id === agentExchange.id));
      const echoed = await call(token, { action: 'send', to: ['Claude'], text: 'Resposta de ' + name, request_id: 'fixture-agent-' + name, reply_to: agentExchange.id });
      assert.equal(echoed.thread_id, agentExchange.thread_id);
    }
    assert.equal((await call(claude, { action: 'pending' })).deliveries.filter(m => m.reply_to === agentExchange.id).length, 3);
    await call(gpt, { action: 'ack', message_id: root.id });
    const reply = await call(claude, { action: 'send', to: ['Ian'], text: 'Resposta pelo MCP', request_id: 'reply-fixture-claude', reply_to: root.id });
    assert.equal(reply.thread_id, root.thread_id);
    // Foregrounding the same artifact must show a real MCP reply without a manual refresh.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.getByTitle(/^Recebida por ChatGPT · Aguardando (?=.*Claude)(?=.*Gemini)(?=.*Dot)/).waitFor();
    // A message the person is shown is received: the pane says so to the host itself, once, with no button to press.
    const row = page.getByTestId('directed-message').filter({ hasText: 'Resposta pelo MCP' });
    // One line over the first unseen message. An answer right under its message does not quote it again.
    await page.getByRole('listitem').filter({ hasText: /^Novas$/ }).waitFor();
    assert.equal(await row.getByText('Você: @Claude', { exact: false }).count(), 0);
    await page.getByText('1 mensagem nova', { exact: true }).waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    assert.equal(acks, 1);
    assert.equal(await page.getByRole('button', { name: 'Confirmar recebimento' }).count(), 0);
    // A right-click on a message opens its actions, as its "more" button does.
    await row.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Copiar texto' }).waitFor();
    await page.getByRole('menuitem', { name: 'Responder' }).click();
    await input.fill('@Claude Recebido na mesma conversa');
    await send.click();
    await page.getByText('Recebido na mesma conversa', { exact: false }).waitFor();
    const next = (await call(claude, { action: 'pending' })).deliveries.find(m => m.reply_to === reply.id);
    assert.equal(next.thread_id, root.thread_id);
    await page.evaluate(() => Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' }));
    await page.waitForTimeout(300); // The read that follows the send above has been asked for by now.
    const readsWhileHidden = historyReads;
    const queued = await call(claude, { action: 'send', to: ['Ian'], text: 'Recebida com painel aberto', request_id: 'reply-poll-clause', reply_to: root.id });
    assert.equal(queued.thread_id, root.thread_id);
    await page.clock.fastForward(31_000);
    assert.equal(historyReads, readsWhileHidden, 'the hidden pane must not poll');
    assert.equal(await page.getByText('Recebida com painel aberto', { exact: true }).count(), 0);
    await page.evaluate(() => Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' }));
    await page.clock.fastForward(31_000);
    await page.getByText('Recebida com painel aberto', { exact: true }).waitFor();
    // An answer further down quotes the message it answers, in one line.
    await page.getByTestId('directed-message').filter({ hasText: 'Recebida com painel aberto' }).getByText('Você: @Claude @ChatGPT @Gemini @Dot Teste de grupo').waitFor();
    await page.getByText('2 mensagens novas', { exact: true }).waitFor();
    assert.equal(acks, 2);
    // The @ button starts a mention and opens the list of participants.
    await page.getByRole('button', { name: 'Mencionar alguém' }).click();
    assert.equal(await input.inputValue(), '@');
    await page.getByRole('list', { name: 'Sugestões de menção' }).getByRole('button', { name: /@Dot/ }).click();
    assert.match(await input.inputValue(), /^@Dot\s$/);
    // A picture is attached, shown before sending, sent with the mention, and opens whole from the message.
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
    await page.locator('input[type=file]').setInputFiles({ name: 'tela.png', mimeType: 'image/png', buffer: png });
    await page.getByRole('button', { name: 'Remover imagem' }).waitFor();
    await page.getByRole('button', { name: 'Enviar para mencionados' }).click();
    await page.getByRole('button', { name: 'Remover imagem' }).waitFor({ state: 'hidden' });
    const picture = page.getByTestId('directed-message').last().getByRole('button', { name: 'Abrir imagem' });
    await picture.locator('img').waitFor();
    await picture.click();
    await page.getByRole('dialog', { name: 'Imagem' }).getByRole('button', { name: 'Fechar' }).click();
    await page.getByRole('dialog', { name: 'Imagem' }).waitFor({ state: 'hidden' });
    // Pinned from the menu, a message shows at the top; its link is copied; unpinned, it leaves the top.
    const toPin = page.getByTestId('directed-message').filter({ hasText: 'Recebido na mesma conversa' }).last();
    await toPin.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Fixar' }).click();
    const pinned = page.getByRole('region', { name: 'Mensagens fixadas' });
    await pinned.getByRole('button', { name: /Recebido na mesma conversa/ }).click();
    await toPin.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Copiar link' }).click();
    await page.getByText('Link da mensagem copiado.').waitFor();
    await toPin.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Desafixar' }).click();
    await pinned.waitFor({ state: 'hidden' });
    // Own message: a reaction from the menu, then edited, then deleted after a yes.
    const mine = page.getByTestId('directed-message').filter({ hasText: 'Recebido na mesma conversa' }).last();
    await mine.click({ button: 'right' });
    await page.getByRole('button', { name: 'Reagir com 👍' }).click();
    const chip = mine.getByRole('button', { name: /^👍 1: Você/ });
    await chip.waitFor();
    assert.equal(await chip.getAttribute('aria-pressed'), 'true');
    assert.equal((await call(claude, { action: 'history' })).items.find((m) => m.text.includes('Recebido na mesma conversa')).reactions[0].emoji, '👍');
    await chip.click();
    await chip.waitFor({ state: 'hidden' });
    // Any other emoji: the button at the end of the row opens every emoji, with search.
    await mine.click({ button: 'right' });
    await page.getByRole('button', { name: 'Mais emojis' }).click();
    await page.getByRole('searchbox', { name: 'Buscar emoji' }).fill('foguete');
    await page.getByRole('gridcell', { name: 'Foguete', exact: true }).click();
    const rocket = mine.getByRole('button', { name: /^🚀 1: Você/ });
    await rocket.click();
    await rocket.waitFor({ state: 'hidden' });
    // By the keyboard alone (#599): arrows walk the row of reactions, and the emoji search picks with Enter.
    const focusedName = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? '');
    await mine.getByRole('button', { name: 'Mais ações' }).focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Reagir com 👍');
    await page.keyboard.press('ArrowRight');
    assert.equal(await focusedName(), 'Reagir com ❤️');
    await page.keyboard.press('ArrowLeft');
    assert.equal(await focusedName(), 'Reagir com 👍');
    await page.keyboard.press('End');
    assert.equal(await focusedName(), 'Mais emojis');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Buscar emoji');
    await page.keyboard.type('foguete');
    await page.getByRole('gridcell', { name: 'Foguete', exact: true }).waitFor();
    const activeEmoji = () => page.evaluate(() => document.querySelector('[role="gridcell"][data-active]')?.getAttribute('aria-label') ?? '');
    for (let step = 0; step < 6 && await activeEmoji() !== 'Foguete'; step++) await page.keyboard.press('ArrowDown');
    assert.equal(await activeEmoji(), 'Foguete', 'the arrows move through what the search found');
    // A key with a modifier, or one that composes a character, stays with the field: Shift and an arrow selects text.
    await page.keyboard.press('Shift+ArrowLeft');
    assert.equal(await activeEmoji(), 'Foguete');
    assert.equal(await page.evaluate(() => { const field = document.activeElement; return field.selectionEnd - field.selectionStart; }), 1);
    await page.keyboard.press('Shift+Enter');
    await page.evaluate(() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true })));
    assert.equal(await rocket.count(), 0, 'neither picks an emoji');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await rocket.waitFor();
    await rocket.click();
    await rocket.waitFor({ state: 'hidden' });
    // Nothing hidden from a screen reader takes focus from Tab, and a divider that carries words is not a separator.
    assert.deepEqual(await page.locator('[aria-hidden="true"]').evaluateAll((all) => all.filter((el) => el.tabIndex >= 0).map((el) => el.outerHTML.slice(0, 80))), []);
    assert.equal(await page.locator('[role="separator"]').filter({ hasText: /\S/ }).count(), 0);
    await mine.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Editar' }).click();
    assert.equal(await input.inputValue(), '@Claude Recebido na mesma conversa');
    await input.fill('@Claude Recebido e corrigido');
    await input.press('Enter');
    const edited = page.getByTestId('directed-message').filter({ hasText: 'Recebido e corrigido' }).last();
    await edited.getByText('(editada)').waitFor();
    assert.equal(await input.inputValue(), '');
    await edited.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Apagar' }).click();
    // The question starts on the answer that loses nothing, and Escape is that answer (#599).
    const sure = page.getByRole('alertdialog', { name: 'Apagar mensagem' });
    await page.waitForFunction(() => document.activeElement?.textContent === 'Cancelar');
    await page.keyboard.press('Escape');
    await sure.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.activeElement instanceof HTMLTextAreaElement);
    assert.equal(await edited.getByText('Recebido e corrigido').count(), 1);
    await edited.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Apagar' }).click();
    await sure.getByRole('button', { name: 'Apagar' }).click();
    await page.getByText('Recebido e corrigido').waitFor({ state: 'hidden' });
    await page.getByText('Mensagem apagada', { exact: true }).first().waitFor();
    await input.fill('Pedido sem destinatário');
    await page.getByRole('button', { name: /send/i }).last().click();
    assert.equal(fallback, 1);
    await people.click();
    await page.getByRole('button', { name: 'Remover @Claude' }).click();
    await page.getByRole('button', { name: 'Remover @Claude' }).waitFor({ state: 'hidden' });
    assert.ok((await call(claude, { action: 'pending' })).error);
    assert.deepEqual(browserErrors, []);
  } finally { await browser.close(); await host.close(); }
});
