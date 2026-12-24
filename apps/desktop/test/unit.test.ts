import type { RemoteRecord } from '../src/library.ts';
import type { DesktopMenuItem, MenuOptions } from '../src/menu.ts';
import type { ServersView } from '../src/servers.ts';
import { present } from './lib/assertions.ts';
const setUnknown = (settings: Settings, name: unknown, value: unknown): void => Reflect.apply(settings.set, settings, [name, value]);
/**
 * The app's decisions that need no Electron: the profile and its guards (profile.mjs), the origin allowlist and what a
 * view's navigation does (navigation.mjs), back and forward over tabs (history.mjs), the window's own settings
 * (settings.mjs), and what the home page may ask of the Library API (library.mjs).
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { desktopChangelog, releaseNotesSources } from '../src/changelog.ts';
import { TabHistory, folderOfEntry, homeEntry, tabOfEntry } from '../src/history.ts';
import { failureReply } from '../src/errors.ts';
import {
  LibraryError,
  createArg,
  etagArg,
  folderCreateArg,
  folderDeleteArg,
  folderIdArg,
  folderNameArg,
  folderPatchArg,
  folderRouteArg,
  moveOptionsArg,
  idArg,
  libraryClient,
  linkArg,
  moveSubjectArg,
  patchArg,
  placeArg,
  settingsCallArg,
  settingsRouteArg,
  startsBlank,
} from '../src/library.ts';
import { SETTINGS_ROUTES, type SettingsRoute } from '@openartifactsai/library-page/library';
import { OriginAllowlist, decide, decideServer, externalTarget, serverSubframeAllowed, shellArtifactId, subframeAllowed } from '../src/navigation.ts';
import { daemonEnv, daemonOnDefaultPort, resolveProfile } from '../src/profile.ts';
import { Servers, serverAddress, suggestName } from '../src/servers.ts';
import { Settings, chromiumLang } from '../src/settings.ts';
import { inflateSync } from 'node:zlib';
import { APP_LOOK, drawIcon, markPart } from '../scripts/placeholder-icon.ts';
import { until } from './lib/env.ts';

const user = '/Users/someone';
/** A path as the profile makes one: resolved (`/tmp/p` is `D:\tmp\p` on Windows). */
const abs = (...parts: string[]) => resolve(...parts);

describe('profile', () => {
  const dev = (argv: string[], env = {}) => resolveProfile({ argv, env, packaged: false, userHome: user, accountHome: user });

  it("a development run with a home and a port of its own starts, with Electron's folders under the home", () => {
    const profile = dev(['--home', '/tmp/p/oa', '--port', '4891']);
    assert.deepEqual(profile.problems, []);
    assert.equal(profile.home, abs('/tmp/p/oa'));
    assert.equal(profile.port, 4891);
    assert.deepEqual(profile.paths, {
      userData: join(abs('/tmp/p/oa'), 'desktop', 'user-data'),
      sessionData: join(abs('/tmp/p/oa'), 'desktop', 'session'),
      logs: join(abs('/tmp/p/oa'), 'desktop', 'logs'),
      crashDumps: join(abs('/tmp/p/oa'), 'desktop', 'crash-dumps'),
    });
  });

  it('takes the home and the port from the environment too; arguments win', () => {
    assert.equal(dev([], { OPEN_ARTIFACTS_HOME: '/tmp/e', OPEN_ARTIFACTS_PORT: '4892' }).home, abs('/tmp/e'));
    assert.equal(dev(['--home=/tmp/a', '--port=4893'], { OPEN_ARTIFACTS_HOME: '/tmp/e', OPEN_ARTIFACTS_PORT: '4892' }).port, 4893);
    assert.equal(dev(['--home=/tmp/a', '--port=4893'], { OPEN_ARTIFACTS_HOME: '/tmp/e' }).home, abs('/tmp/a'));
  });

  it("a development run refuses the default home, under HOME or under the account's real home", () => {
    assert.match(dev(['--port', '4891']).problems.join(' '), /default home/);
    assert.match(dev(['--home', '~/.agents/open-artifacts', '--port', '4891']).problems.join(' '), /default home/);
    const elsewhere = resolveProfile({
      argv: ['--home', `${user}/.agents/open-artifacts`, '--port', '4891'],
      packaged: false,
      userHome: '/tmp/fake-home',
      accountHome: user,
    });
    assert.match(elsewhere.problems.join(' '), /default home/);
  });

  it('a development run refuses port 4800, and no port at all', () => {
    assert.match(dev(['--home', '/tmp/p', '--port', '4800']).problems.join(' '), /4800/);
    assert.match(dev(['--home', '/tmp/p'], { OPEN_ARTIFACTS_PORT: '4800' }).problems.join(' '), /4800/);
    assert.match(dev(['--home', '/tmp/p']).problems.join(' '), /needs a port/);
    assert.match(dev(['--home', '/tmp/p', '--port', 'abc']).problems.join(' '), /not a port/);
  });

  it('a shared development run (--shared-home) takes the default home and any port, keeping Electron in the home', () => {
    const profile = dev(['--shared-home']);
    assert.deepEqual(profile.problems, []);
    assert.equal(profile.sharedHome, true);
    assert.equal(profile.guarded, false);
    assert.equal(profile.home, abs(user, '.agents', 'open-artifacts'));
    assert.equal(profile.port, null);
    assert.equal(present(profile.paths).userData, join(abs(user, '.agents', 'open-artifacts'), 'desktop', 'user-data'));
    assert.deepEqual(dev(['--shared-home', '--home', '~/.agents/open-artifacts', '--port', '4800']).problems, []);
    // The account's real home folder counts as the default home too.
    const elsewhere = resolveProfile({ argv: ['--shared-home', '--home', `${user}/.agents/open-artifacts`], packaged: false, userHome: '/tmp/fake-home', accountHome: user });
    assert.deepEqual(elsewhere.problems, []);
    assert.equal(dev([]).sharedHome, false);
  });

  it('--shared-home is refused with another home, in test mode, and in a packaged app', () => {
    const other = dev(['--shared-home', '--home', '/tmp/p', '--port', '4891']);
    assert.match(other.problems.join(' '), /uses the default home/);
    assert.equal(other.sharedHome, false);
    assert.match(dev(['--shared-home'], { OPEN_ARTIFACTS_HOME: '/tmp/e' }).problems.join(' '), /uses the default home/);
    const test = dev(['--shared-home', '--test-mode']);
    assert.match(test.problems.join(' '), /not for test mode/);
    assert.match(test.problems.join(' '), /does not use the default home/);
    assert.equal(test.guarded, true);
    const packagedTest = resolveProfile({ argv: ['--shared-home'], env: { OA_DESKTOP_TEST: '1' }, packaged: true, userHome: user, accountHome: user });
    assert.match(packagedTest.problems.join(' '), /not for test mode/);
    const packaged = resolveProfile({ argv: ['--shared-home'], env: {}, packaged: true, userHome: user, accountHome: user });
    assert.match(packaged.problems.join(' '), /for development runs/);
  });

  it("a packaged app runs on the default home and port, with Electron's own folders", () => {
    const profile = resolveProfile({ argv: [], env: {}, packaged: true, userHome: user, accountHome: user });
    assert.deepEqual(profile.problems, []);
    assert.equal(profile.home, abs(user, '.agents', 'open-artifacts'));
    assert.equal(profile.paths, null);
    assert.equal(profile.guarded, false);
  });

  it('the packaged app in test mode is guarded as a development run: its own home, port and Electron folders', () => {
    const packagedTest = (argv: string[], env = {}) =>
      resolveProfile({ argv: ['--test-mode', ...argv], env, packaged: true, userHome: user, accountHome: user });
    const profile = packagedTest(['--home', '/tmp/p/oa', '--port', '4891']);
    assert.deepEqual(profile.problems, []);
    assert.equal(profile.guarded, true);
    assert.equal(present(profile.paths).userData, join(abs('/tmp/p/oa'), 'desktop', 'user-data'));
    assert.equal(present(profile.paths).crashDumps, join(abs('/tmp/p/oa'), 'desktop', 'crash-dumps'));
    assert.match(packagedTest(['--port', '4891']).problems.join(' '), /default home/);
    assert.match(packagedTest(['--home', '/tmp/p', '--port', '4800']).problems.join(' '), /4800/);
    assert.match(packagedTest(['--home', '/tmp/p']).problems.join(' '), /needs a port/);
    // OA_DESKTOP_TEST=1 is test mode too.
    assert.match(
      resolveProfile({ argv: [], env: { OA_DESKTOP_TEST: '1' }, packaged: true, userHome: user, accountHome: user }).problems.join(' '),
      /default home/,
    );
  });

  it('DevTools only in test mode; --open collects artifacts', () => {
    assert.match(dev(['--home', '/tmp/p', '--port', '4891', '--devtools-port', '9333']).problems.join(' '), /test mode/);
    const test = dev(['--home', '/tmp/p', '--port', '4891', '--test-mode', '--devtools-port', '9333', '--open', 'art_a', '--open=art_b']);
    assert.deepEqual(test.problems, []);
    assert.equal(test.debugPort, 9333);
    assert.deepEqual(test.open, ['art_a', 'art_b']);
  });

  it('a daemon on 4800 is recognised from its daemon.json', () => {
    assert.equal(daemonOnDefaultPort({ url: 'http://127.0.0.1:4800' }), true);
    assert.equal(daemonOnDefaultPort({ url: 'http://127.0.0.1:4891' }), false);
    assert.equal(daemonOnDefaultPort(null), false);
  });

  it("the daemon starts with the profile's home and port, without another daemon's entry or an agent's session", () => {
    const env = daemonEnv(
      { PATH: '/bin', OPEN_ARTIFACTS_DAEMON_BIN: '/x', OPEN_ARTIFACTS_SESSION: 's', OPEN_ARTIFACTS_HARNESS: 'h', ELECTRON_RUN_AS_NODE: '1', OA_DESKTOP_TEST: '1' },
      { home: '/tmp/p', port: 4891 },
    );
    assert.deepEqual(env, { PATH: '/bin', OPEN_ARTIFACTS_HOME: '/tmp/p', OPEN_ARTIFACTS_PORT: '4891' });
    assert.equal(daemonEnv({}, { home: '/tmp/p', port: 4891, workspace: '/tmp/p-workspace' }).OPEN_ARTIFACTS_HOME_WORKSPACE, '/tmp/p-workspace');
  });

  it('reads the variables by their names before 0.23 too, and refuses the home before 0.23 as a default home', () => {
    assert.equal(dev([], { OPEN_ARTIFACT_HOME: '/tmp/old', OPEN_ARTIFACT_PORT: '4894' }).home, abs('/tmp/old'));
    assert.equal(dev([], { OPEN_ARTIFACT_HOME: '/tmp/old', OPEN_ARTIFACT_PORT: '4894' }).port, 4894);
    assert.equal(dev([], { OPEN_ARTIFACTS_HOME: '/tmp/e', OPEN_ARTIFACT_HOME: '/tmp/old' }).home, abs('/tmp/e'));
    assert.equal(dev(['--home', '/tmp/p', '--port', '4891'], { OPEN_ARTIFACT_HOME_WORKSPACE: '~/w' }).workspace, abs(user, 'w'));
    assert.match(dev(['--home', '~/.agents/open-artifact', '--port', '4891']).problems.join(' '), /default home/);
    assert.match(dev(['--port', '4891'], { OPEN_ARTIFACT_HOME: `${user}/.agents/open-artifact` }).problems.join(' '), /default home/);
    assert.deepEqual(dev(['--shared-home', '--home', '~/.agents/open-artifact']).problems, []);
  });

  it("a run on the person's own home finds it with resolveHome (which moves the home before 0.23); a guarded run never does", () => {
    const asked: string[] = [];
    const findHome = (userHome: string) => {
      asked.push(userHome);
      return `${userHome}/.agents/open-artifact`;
    };
    const packaged = resolveProfile({ argv: [], env: {}, packaged: true, userHome: user, accountHome: user, findHome });
    assert.equal(packaged.home, `${user}/.agents/open-artifact`);
    assert.deepEqual(packaged.problems, []);
    // The default home named by either name, as an older launcher does, is the person's own home too.
    const named = resolveProfile({ argv: ['--home', `${user}/.agents/open-artifact`], env: {}, packaged: true, userHome: user, accountHome: user, findHome });
    assert.equal(named.home, `${user}/.agents/open-artifact`);
    const shared = resolveProfile({ argv: ['--shared-home'], env: {}, packaged: false, userHome: user, accountHome: user, findHome });
    assert.equal(shared.home, `${user}/.agents/open-artifact`);
    assert.equal(present(shared.paths).userData, join(`${user}/.agents/open-artifact`, 'desktop', 'user-data'));
    // Under the account's real home folder when HOME points elsewhere.
    resolveProfile({ argv: ['--shared-home', '--home', `${user}/.agents/open-artifacts`], packaged: false, userHome: '/tmp/fake-home', accountHome: user, findHome });
    assert.deepEqual(asked, [user, user, user, user]);
    // A home of its own is used as it is; a guarded run never looks for the person's home.
    assert.equal(resolveProfile({ argv: ['--home', '/tmp/mine'], env: {}, packaged: true, userHome: user, accountHome: user, findHome }).home, abs('/tmp/mine'));
    resolveProfile({ argv: ['--port', '4891'], env: {}, packaged: false, userHome: user, accountHome: user, findHome });
    resolveProfile({ argv: ['--test-mode', '--port', '4891'], env: {}, packaged: true, userHome: user, accountHome: user, findHome });
    assert.equal(asked.length, 4);
  });

  it('a run on the person\'s own home, by default, finds the home before 0.23 and moves it (a home of its own in a temp folder)', () => {
    const userHome = mkdtempSync(join(tmpdir(), 'oa-unit-legacy-home-'));
    try {
      mkdirSync(join(userHome, '.agents', 'open-artifact'), { recursive: true });
      writeFileSync(join(userHome, '.agents', 'open-artifact', 'settings.json'), '{}');
      const profile = resolveProfile({ argv: [], env: {}, packaged: true, userHome: realpathSync(userHome), accountHome: null });
      assert.equal(profile.home, join(realpathSync(userHome), '.agents', 'open-artifacts'));
      assert.ok(existsSync(join(profile.home, 'settings.json')));
    } finally {
      rmSync(userHome, { recursive: true, force: true });
    }
  });

  it("the daemon's environment loses another daemon's entry and an agent's session by their names before 0.23 too", () => {
    const env = daemonEnv(
      { PATH: '/bin', OPEN_ARTIFACT_DAEMON_BIN: '/x', OPEN_ARTIFACT_DAEMON_URL: 'http://x', OPEN_ARTIFACT_SESSION: 's', OPEN_ARTIFACT_HARNESS: 'h' },
      { home: '/tmp/p', port: 4891 },
    );
    assert.deepEqual(env, { PATH: '/bin', OPEN_ARTIFACTS_HOME: '/tmp/p', OPEN_ARTIFACTS_PORT: '4891' });
  });

  it("a guarded run's Open Artifacts folder is beside its home, never the person's ~/OpenArtifacts", () => {
    // Its daemon and the person's agents' daemon would otherwise make artifacts in the same folders, each with a
    // record the other never sees.
    assert.equal(dev(['--home', '/tmp/p/oa', '--port', '4891']).workspace, `${abs('/tmp/p/oa')}-workspace`);
    assert.equal(dev(['--home', '/tmp/p/oa', '--port', '4891'], { OPEN_ARTIFACTS_HOME_WORKSPACE: '~/w' }).workspace, abs(user, 'w'));
    const test = resolveProfile({ argv: ['--test-mode', '--home', '/tmp/t', '--port', '4891'], env: {}, packaged: true, userHome: user, accountHome: user });
    assert.equal(test.workspace, `${abs('/tmp/t')}-workspace`);
    // The person's own library keeps the daemon's default (or what its settings.json says).
    assert.equal(dev(['--shared-home']).workspace, null);
    assert.equal(resolveProfile({ argv: [], env: {}, packaged: true, userHome: user, accountHome: user }).workspace, null);
    const env = daemonEnv({}, dev(['--home', '/tmp/p/oa', '--port', '4891']));
    assert.equal(env.OPEN_ARTIFACTS_HOME_WORKSPACE, `${abs('/tmp/p/oa')}-workspace`);
    assert.equal(daemonEnv({}, dev(['--shared-home'])).OPEN_ARTIFACTS_HOME_WORKSPACE, undefined);
  });
});

describe('navigation', () => {
  const allowlist = new OriginAllowlist();
  allowlist.setDaemon('http://127.0.0.1:4891');
  allowlist.fromDaemon({
    origins: [],
    entries: [{ origin: 'http://127.0.0.1:5001' }, { pattern: 'http://*.frame.localhost:4891' }, { origin: 'https://remote.example', remote: true }],
  });
  const current = 'art_one';

  it('allows exactly the daemon and the listed local origins', () => {
    assert.equal(allowlist.allows('http://127.0.0.1:4891/a/x'), true);
    assert.equal(allowlist.allows('http://127.0.0.1:5001/docs/'), true);
    assert.equal(allowlist.allows('http://art1.frame.localhost:4891/'), true);
    assert.equal(allowlist.allows('http://frame.localhost:4891/'), false);
    assert.equal(allowlist.allows('http://127.0.0.1:5002/'), false, 'not all of loopback');
    assert.equal(allowlist.allows('https://remote.example/'), false, 'remote pages are not shown');
    assert.equal(allowlist.allows('file:///etc/passwd'), false);
  });

  it('the same artifact stays; another artifact opens a tab; the home page goes to the first tab', () => {
    assert.deepEqual(decide('http://127.0.0.1:4891/a/art_one?x=1#p', { allowlist, current }), { action: 'allow' });
    assert.deepEqual(decide('http://127.0.0.1:4891/a/art_two?oa_view=t', { allowlist, current }), { action: 'open-tab', id: 'art_two' });
    assert.deepEqual(decide('http://127.0.0.1:5001/a/art_three', { allowlist, current }), { action: 'open-tab', id: 'art_three' });
    assert.deepEqual(decide('http://127.0.0.1:4891/', { allowlist, current }), { action: 'home' });
    assert.deepEqual(decide('http://127.0.0.1:4891/?tab=types', { allowlist, current }), { action: 'home' });
  });

  it('other pages of allowed origins are blocked; the web goes to the system browser; the rest is blocked', () => {
    assert.deepEqual(decide('http://127.0.0.1:4891/types', { allowlist, current }), { action: 'block' });
    assert.deepEqual(decide('http://127.0.0.1:5001/', { allowlist, current }), { action: 'block' });
    assert.deepEqual(decide('https://example.com/x', { allowlist, current }), { action: 'external', url: 'https://example.com/x' });
    assert.deepEqual(decide('http://127.0.0.1:5002/', { allowlist, current }), { action: 'external', url: 'http://127.0.0.1:5002/' });
    assert.deepEqual(decide('file:///etc/passwd', { allowlist, current }), { action: 'block' });
    assert.deepEqual(decide('javascript:alert(1)', { allowlist, current }), { action: 'block' });
    assert.deepEqual(decide('not a url', { allowlist, current }), { action: 'block' });
  });

  it("subframes: the page's own and allowed origins only", () => {
    assert.equal(subframeAllowed('blob:http://127.0.0.1:5001/1234', allowlist), true);
    assert.equal(subframeAllowed('about:srcdoc', allowlist), true);
    assert.equal(subframeAllowed('http://127.0.0.1:5001/docs/', allowlist), true);
    assert.equal(subframeAllowed('https://example.com/', allowlist), false);
  });

  it("subframes: a slide's video players, and inside one the web but not this computer", () => {
    for (const player of [
      'https://www.youtube-nocookie.com/embed/M7lc1UVf-VE?playsinline=1&autoplay=1',
      'https://www.youtube.com/embed/M7lc1UVf-VE',
      'https://player.vimeo.com/video/76979871?dnt=1',
      'https://www.loom.com/embed/0123456789abcdef0123456789abcdef',
      'https://drive.google.com/file/d/abcdefghijklmnopqrstuvwxyz/preview',
    ])
      assert.equal(subframeAllowed(player, allowlist), true, player);
    for (const other of [
      'http://www.youtube-nocookie.com/embed/M7lc1UVf-VE',
      'https://www.youtube-nocookie.com:8443/embed/M7lc1UVf-VE',
      'https://www.youtube.com/watch?v=M7lc1UVf-VE',
      'https://evil.example/embed/www.youtube-nocookie.com',
      'https://www.youtube-nocookie.com.evil.example/embed/x',
      'https://user:pw@player.vimeo.com/video/1',
    ])
      assert.equal(subframeAllowed(other, allowlist), false, other);
    const player = 'https://www.youtube-nocookie.com/embed/M7lc1UVf-VE';
    const page = 'http://127.0.0.1:5001/slides/x/';
    assert.equal(subframeAllowed('https://accounts.example.com/frame', allowlist, [player, page]), true);
    assert.equal(subframeAllowed('https://accounts.example.com/frame', allowlist, [page]), false);
    assert.equal(subframeAllowed('http://127.0.0.1:9999/', allowlist, [player, page]), false);
    assert.equal(subframeAllowed('http://evil.localhost/', allowlist, [player, page]), false);
    assert.equal(subframeAllowed('file:///etc/passwd', allowlist, [player, page]), false);
  });

  it('reads the artifact id of a Shell address', () => {
    assert.equal(shellArtifactId('http://127.0.0.1:4891/a/art_x%20y?z'), 'art_x y');
    assert.equal(shellArtifactId('http://127.0.0.1:4891/b/art_x'), null);
  });
});

describe('navigation: the sites this computer is connected to', () => {
  const allowlist = new OriginAllowlist();
  allowlist.setDaemon('http://127.0.0.1:4891');
  allowlist.fromDaemon({ origins: [], entries: [{ pattern: 'http://*.frame.localhost:4891' }] });
  allowlist.setServers(['https://oa.example.com', 'http://localhost:5100/', 'not a url', 'ftp://x.example', 'http://127.0.0.1:4891']);

  it("only the sites in the list, and never this computer's own pages", () => {
    assert.deepEqual(allowlist.servers, ['https://oa.example.com', 'http://localhost:5100', 'http://127.0.0.1:4891']);
    assert.equal(allowlist.serverOf('https://oa.example.com/a/art_1'), 'https://oa.example.com');
    assert.equal(allowlist.serverOf('http://localhost:5100/auth/sign-in'), 'http://localhost:5100');
    assert.equal(allowlist.serverOf('https://other.example.com/'), null);
    assert.equal(allowlist.serverOf('http://localhost:5101/'), null, 'another port is another origin');
    assert.equal(allowlist.serverOf('http://127.0.0.1:4891/a/art_1'), null, 'the daemon is never a site');
    assert.equal(allowlist.allows('https://oa.example.com/'), false, 'a site never joins the local allowlist');
  });

  it("a site's page stays on its site; local Shells open tabs; everything else goes to the browser", () => {
    assert.deepEqual(decideServer('https://oa.example.com/a/art_1?x', { allowlist }), { action: 'allow' });
    assert.deepEqual(decideServer('http://localhost:5100/auth/sign-in?return_to=%2F', { allowlist }), { action: 'allow' });
    assert.deepEqual(decideServer('http://127.0.0.1:4891/a/art_2', { allowlist }), { action: 'open-tab', id: 'art_2' });
    assert.deepEqual(decideServer('http://127.0.0.1:4891/', { allowlist }), { action: 'home' });
    assert.deepEqual(decideServer('http://127.0.0.1:4891/types', { allowlist }), { action: 'block' });
    assert.deepEqual(decideServer('https://accounts.example.net/login', { allowlist }), { action: 'external', url: 'https://accounts.example.net/login' });
    assert.deepEqual(decideServer('file:///etc/passwd', { allowlist }), { action: 'block' });
    assert.deepEqual(decideServer('javascript:alert(1)', { allowlist }), { action: 'block' });
  });

  it("a site's subframes: its own and the web (its CSP decides), never this computer's pages", () => {
    assert.equal(serverSubframeAllowed('http://art1--x.content.localhost:5100/', allowlist), true);
    assert.equal(serverSubframeAllowed('about:srcdoc', allowlist), true);
    assert.equal(serverSubframeAllowed('http://art1.frame.localhost:4891/docs/', allowlist), false);
    assert.equal(serverSubframeAllowed('http://127.0.0.1:4891/a/art_1', allowlist), false);
    assert.equal(serverSubframeAllowed('file:///etc/passwd', allowlist), false);
  });

  it('an external link is http(s) with the userinfo removed, and the log is only the origin and the path', () => {
    assert.equal(externalTarget('file:///etc/passwd'), null);
    assert.equal(externalTarget('javascript:alert(1)'), null);
    assert.equal(externalTarget('not a url'), null);
    const secret = externalTarget('https://user:pw@host/x?token=secret#h');
    assert.deepEqual(secret, { href: 'https://host/x?token=secret#h', log: 'https://host/x' });
    assert.equal(secret?.href.includes('pw'), false);
    assert.equal(secret?.log.includes('pw'), false);
    assert.equal(secret?.log.includes('token'), false);
    assert.deepEqual(externalTarget('https://example.com/x'), { href: 'https://example.com/x', log: 'https://example.com/x' });
    // Loopback is still a link the browser may open. Refusing it would change decide's external result.
    assert.equal(externalTarget('http://127.0.0.1:5002/')?.href, 'http://127.0.0.1:5002/');
  });
});

describe('the servers switcher, as the main process keeps it', () => {
  it('takes https; asks before plain http; refuses the rest', () => {
    assert.deepEqual(serverAddress('oa.example.com'), { host: 'https://oa.example.com', insecure: false });
    assert.deepEqual(serverAddress(' https://oa.example.com/some/path '), { host: 'https://oa.example.com', insecure: false });
    assert.deepEqual(serverAddress('http://10.0.0.2:8080'), { host: 'http://10.0.0.2:8080', needsConfirm: 'http' });
    assert.deepEqual(serverAddress('http://10.0.0.2:8080', { insecure: true }), { host: 'http://10.0.0.2:8080', insecure: true });
    for (const bad of ['', 'ftp://x.example', 'https://user:pw@x.example', 'file:///etc']) assert.throws(() => serverAddress(bad), bad);
  });

  it('suggests a name the daemon takes, from the address', () => {
    assert.equal(suggestName('https://oa.example.com'), 'oa');
    assert.equal(suggestName('https://oa.example.com', ['oa', 'oa-2']), 'oa-3');
    assert.equal(suggestName('http://localhost:5100'), 'localhost');
    assert.equal(suggestName('https://[::1]:5100'), 'server');
  });

  /** A fake of the daemon's routes: what was asked, and the settings as the daemon would keep them. */
  function fakeDaemon() {
    const calls: [string, unknown][] = [];
    const daemon: { remotes: (RemoteRecord & { token?: string })[]; cloud: { default: string | null; publish: string }; waits: number } = {
      remotes: [],
      cloud: { default: null, publish: 'manual' },
      waits: 0,
    };
    const library = {
      async call(name: string, { body }: { body?: { name?: string; host?: string; default?: string; publish?: string } } = {}) {
        calls.push([name, body ?? null]);
        if (name === 'remotes')
          return {
            remotes: daemon.remotes.map((r) => ({ ...r, default: r.name === (daemon.cloud.default ?? (daemon.remotes.length === 1 ? r.name : null)) })),
            cloud: daemon.cloud,
          };
        if (name === 'desktop.settings') return { openInDesktop: false };
        if (name === 'remotes.add')
          return {
            name: body?.name ?? '',
            host: body?.host ?? '',
            user_code: 'ABCD-EFGH',
            verification_uri: `${body?.host}/link/device`,
            verification_uri_complete: `${body?.host}/link/device?user_code=ABCD-EFGH`,
          };
        if (name === 'remotes.add.wait') {
          daemon.waits += 1;
          daemon.remotes.push({
            name: body?.name ?? '',
            host: 'https://oa.example.com',
            user: { name: 'Ada' },
            signedIn: true,
            reachable: true,
            connected: true,
            token: 'secret-token',
            artifacts: [],
          });
          return { status: 'done' };
        }
        if (name === 'cloud.settings') {
          Object.assign(daemon.cloud, body);
          return { cloud: daemon.cloud };
        }
        if (name === 'remotes.remove') {
          daemon.remotes = daemon.remotes.filter((r) => r.name !== body?.name);
          return { removed: body?.name, unlinked: [] };
        }
        throw Object.assign(new Error(`no route ${name}`), { status: 404 });
      },
    };
    const client = libraryClient({
      state: () => ({ url: 'http://127.0.0.1:1', token: 'fixture' }),
      fetchImpl: async (input, init) => {
        const url = new URL(String(input));
        const body = init?.body ? (JSON.parse(String(init.body)) as { name?: string; host?: string; default?: string; publish?: string }) : undefined;
        return Response.json(await library.call(url.pathname.replace('/api/open-artifacts.', ''), { body }));
      },
    });
    return { calls, daemon, library: client };
  }

  it('adds with no browser, sets only the default, asks once, and gives the page no token', async () => {
    const { calls, daemon, library } = fakeDaemon();
    let asked = false;
    const views: ServersView[] = [];
    const servers = new Servers({
      library,
      connected: () => true,
      asked: () => asked,
      setAsked: (on) => (asked = on),
      onChange: (v) => views.push(v),
      log: () => {},
    });
    await servers.refresh();
    assert.equal(servers.view().remotes.length, 0);
    assert.deepEqual(await servers.add({ host: 'http://10.0.0.2' }), { needsConfirm: 'http', host: 'http://10.0.0.2' });
    assert.equal(
      calls.some(([name]) => name === 'remotes.add'),
      false,
      'nothing sent before the http question was answered',
    );

    await servers.add({ host: 'oa.example.com', name: 'team' });
    assert.deepEqual(present(calls.find(([name]) => name === 'remotes.add'))[1], { name: 'team', host: 'https://oa.example.com', browse: false });
    await until(() => servers.view().adding?.state === 'done', 2000);
    const view = servers.view();
    assert.deepEqual([view.remotes[0].name, view.remotes[0].user, view.remotes[0].isDefault], ['team', 'Ada', true]);
    assert.equal(JSON.stringify(views).includes('secret-token'), false, 'a token reached the page');

    assert.equal(servers.shouldAsk(), true);
    await servers.answerAsk(false);
    assert.equal(asked, true);
    assert.equal(daemon.cloud.publish, 'manual', 'not turned on by a no');
    daemon.remotes.push({ name: 'other', host: 'https://other.example.com', signedIn: true, reachable: false, artifacts: [] });
    await servers.refresh();
    const chosen = await servers.setDefault('other');
    assert.deepEqual(present(calls.filter(([name]) => name === 'cloud.settings').at(-1))[1], { default: 'other' }, 'only the default is sent');
    assert.deepEqual(chosen, { ask: false }, 'asked once only');
    assert.deepEqual(
      [...servers.reachable()],
      [
        ['https://oa.example.com', true],
        ['https://other.example.com', false],
      ],
    );
    await servers.setPublish(true);
    assert.equal(daemon.cloud.publish, 'auto');
    await servers.remove('other');
    assert.deepEqual(
      servers.view().remotes.map((r) => r.name),
      ['team'],
    );
    await assert.rejects(() => servers.setDefault('nobody'));
  });

  it("insecure http is sent only once the person said so, as the CLI's --insecure-http", async () => {
    const { calls, library } = fakeDaemon();
    const servers = new Servers({ library, connected: () => true, asked: () => true, setAsked: () => {}, log: () => {} });
    await servers.add({ host: 'http://10.0.0.2:8080', name: 'lab', insecure: true });
    assert.deepEqual(present(calls.find(([name]) => name === 'remotes.add'))[1], {
      name: 'lab',
      host: 'http://10.0.0.2:8080',
      browse: false,
      insecureHttp: true,
    });
    await servers.cancel();
  });
});

describe('profile: test-mode looks', () => {
  const dev = (argv: string[]) =>
    resolveProfile({ argv: ['--home', '/tmp/p', '--port', '4891', ...argv], env: {}, packaged: false, userHome: user, accountHome: user });

  it('--locale, --theme and --thumbnails only in test mode, with known values', () => {
    const test = dev(['--test-mode', '--locale', 'zh', '--theme', 'dark', '--thumbnails']);
    assert.deepEqual(test.problems, []);
    assert.deepEqual([test.locale, test.theme, test.thumbnails], ['zh', 'dark', true]);
    const plain = dev(['--test-mode']);
    assert.deepEqual([plain.locale, plain.theme, plain.thumbnails], [null, null, false]);
    for (const flag of [['--locale', 'en'], ['--theme', 'light'], ['--thumbnails']]) {
      assert.match(dev(flag).problems.join(' '), /test mode only/, flag.join(' '));
    }
    assert.match(dev(['--test-mode', '--locale', 'fr']).problems.join(' '), /en or zh/);
    assert.match(dev(['--test-mode', '--theme', 'sepia']).problems.join(' '), /light or dark/);
  });
});

describe('tab history', () => {
  it('goes back and forward like a browser; a visit after going back drops what was ahead', () => {
    const h = new TabHistory('home');
    assert.equal(h.canBack, false);
    h.visit('a');
    h.visit('b');
    h.visit('b');
    assert.deepEqual(h.entries, ['home', 'a', 'b']);
    assert.equal(h.back(), 'a');
    assert.equal(h.back(), 'home');
    assert.equal(h.back(), null);
    assert.equal(h.forward(), 'a');
    h.visit('c');
    assert.deepEqual(h.entries, ['home', 'a', 'c']);
    assert.equal(h.canForward, false);
    assert.equal(h.forward(), null);
  });

  it("a closed tab's entries go, and two same entries that then meet become one", () => {
    const h = new TabHistory('home');
    for (const id of ['a', 'b', 'a', 'c']) h.visit(id);
    h.remove('b');
    assert.deepEqual(h.entries, ['home', 'a', 'c']);
    assert.equal(h.current, 'c');
    h.back();
    h.remove('a');
    assert.deepEqual(h.entries, ['home', 'c']);
    assert.equal(h.current, 'home');
    h.remove('home', 'home');
    h.remove('c', 'home');
    assert.deepEqual(h.entries, ['home']);
  });

  it("the home tab's entries carry the library folder it showed: back goes up the folders opened, then over tabs", () => {
    const folder = 'fld_trips00000a';
    assert.equal(homeEntry('home', null), 'home');
    assert.equal(homeEntry('home', folder), `home#folder/${folder}`);
    assert.equal(tabOfEntry(homeEntry('home', folder)), 'home');
    assert.equal(folderOfEntry(homeEntry('home', folder)), folder);
    assert.equal(folderOfEntry('home'), null);
    assert.equal(tabOfEntry('art_a'), 'art_a');
    assert.equal(folderOfEntry('art_a'), null);
    // The library, a folder of it, a tab, the library at the folder again: back goes tab, folder, top level.
    const h = new TabHistory('home');
    h.visit(homeEntry('home', folder));
    h.visit('art_a');
    h.visit(homeEntry('home', folder));
    assert.equal(h.back(), 'art_a');
    assert.equal(h.back(), homeEntry('home', folder));
    assert.equal(h.back(), 'home');
    // A closed tab's entries go by their tab: the home tab's folders stay.
    h.forward();
    h.forward();
    h.remove('art_a', 'home');
    assert.deepEqual(h.entries, ['home', homeEntry('home', folder)]);
  });
});

describe('settings', () => {
  it("keeps the sidebar's state in settings.json, refuses what is not a setting, and starts from defaults", () => {
    const dir = mkdtempSync(join(tmpdir(), 'oa-desktop-settings-'));
    try {
      const first = new Settings(dir);
      assert.equal(first.get('sidebarCollapsed'), false);
      first.set('sidebarCollapsed', true);
      assert.deepEqual(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')), {
        sidebarCollapsed: true,
        theme: 'system',
        locale: 'system',
        artifactsFolder: '',
        autoPublishAsked: false,
        appAutoCheck: true,
        appAutoDownload: process.platform === 'win32',
        agentsNoticeVersion: '',
      });
      assert.equal(new Settings(dir).get('sidebarCollapsed'), true);
      assert.throws(() => setUnknown(first, 'sidebarCollapsed', 'yes'), /not a setting/);
      assert.throws(() => setUnknown(first, 'token', 'x'), /not a setting/);
      writeFileSync(join(dir, 'settings.json'), '{ not json');
      assert.equal(new Settings(dir).get('sidebarCollapsed'), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the look and the language: only their choices, kept, and a stored value that is not one is the default', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oa-desktop-settings-'));
    try {
      const first = new Settings(dir);
      assert.deepEqual([first.get('theme'), first.get('locale')], ['system', 'system']);
      first.set('theme', 'dark');
      first.set('locale', 'zh-CN');
      assert.deepEqual([new Settings(dir).get('theme'), new Settings(dir).get('locale')], ['dark', 'zh-CN']);
      for (const [name, value] of [
        ['theme', 'blue'],
        ['theme', true],
        ['locale', 'zh'],
        ['locale', 'fr'],
        ['locale', ''],
      ]) {
        assert.throws(() => setUnknown(first, name, value), /not a setting/, `${name} = ${value}`);
      }
      writeFileSync(join(dir, 'settings.json'), JSON.stringify({ sidebarCollapsed: true, theme: 'sepia', locale: 'de' }));
      const read = new Settings(dir);
      assert.deepEqual([read.get('sidebarCollapsed'), read.get('theme'), read.get('locale')], [true, 'system', 'system']);
      // Chromium's --lang: none for the system's language.
      assert.deepEqual(['system', 'en', 'zh-CN', 'zh'].map(chromiumLang), [null, 'en-US', 'zh-CN', 'zh-CN']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('what the home page may ask', () => {
  it('ids are artifact ids, exactly', () => {
    assert.equal(idArg('art_abc'), 'art_abc');
    for (const bad of ['../daemon.json', 'open-artifacts://artifact/art_a', '', 7, null, 'a b']) assert.throws(() => idArg(bad), LibraryError, String(bad));
  });

  it('a change is a title or pinned, nothing else', () => {
    assert.deepEqual(patchArg({ title: '  Ferry  ', pinned: true }), { title: 'Ferry', pinned: true });
    for (const bad of [{ owner: 'x' }, { title: '' }, { title: 'x'.repeat(301) }, { pinned: 'yes' }, {}, [], null]) {
      assert.throws(() => patchArg(bad), LibraryError, JSON.stringify(bad));
    }
  });

  it('a new artifact is a type id and a title; the built-in groups say which start blank', () => {
    assert.deepEqual(createArg({ type: 'docs', title: '  Notes ' }), { type: 'docs', title: 'Notes' });
    assert.deepEqual(createArg({ type: 'design' }), { type: 'design', title: '' });
    for (const bad of [{ type: '../x' }, { type: '' }, { type: 3 }, null]) assert.throws(() => createArg(bad), LibraryError, JSON.stringify(bad));
    assert.deepEqual(['docs', 'sheets', 'whiteboard', 'slides', 'design-system'].map(startsBlank), [true, true, true, true, true]);
    assert.deepEqual(['design', 'data', 'motion', 'page', 'my-type'].map(startsBlank), [false, false, false, false, false]);
  });

  it('a new artifact may be filed in a library folder: a folder id, nothing else', () => {
    assert.deepEqual(createArg({ type: 'docs', title: 'Notes', folderId: 'fld_trips00000a' }), { type: 'docs', title: 'Notes', folderId: 'fld_trips00000a' });
    assert.deepEqual(createArg({ type: 'docs', folderId: null }), { type: 'docs', title: '' });
    for (const bad of ['../x', 'art_abc', '', 7, {}, ['fld_trips00000a']]) {
      assert.throws(() => createArg({ type: 'docs', folderId: bad }), LibraryError, JSON.stringify(bad));
    }
  });

  it("a folder's id, place, name and etag are checked; what is not one is refused", () => {
    assert.equal(folderIdArg('fld_trips00000a'), 'fld_trips00000a');
    for (const bad of ['fld_', 'fld_ABCDEFGHIJ', 'art_trips00000a', 'fld_trips00000a/..', '', null, 7, { id: 'fld_trips00000a' }]) {
      assert.throws(() => folderIdArg(bad), LibraryError, JSON.stringify(bad));
    }
    assert.equal(placeArg(null), null);
    assert.equal(placeArg('fld_trips00000a'), 'fld_trips00000a');
    for (const bad of [undefined, '', 'top', 0]) assert.throws(() => placeArg(bad), LibraryError, String(bad));
    // The name goes as it is: the daemon trims and checks it, and says folder_name_invalid in its own words.
    assert.equal(folderNameArg('  Trips '), '  Trips ');
    assert.equal(folderNameArg(''), '');
    for (const bad of [7, null, undefined, ['Trips']]) assert.throws(() => folderNameArg(bad), LibraryError, String(bad));
    assert.throws(
      () => folderNameArg('x'.repeat(2001)),
      (error: unknown) => error instanceof LibraryError && error.code === 'folder_name_invalid',
    );
    assert.equal(etagArg(undefined), undefined);
    assert.equal(etagArg('3'), '3');
    for (const bad of ['', 3, null, 'a b', 'x'.repeat(65)]) assert.throws(() => etagArg(bad), LibraryError, String(bad));
  });

  it("a folder's change is a name or pinned; a delete an etag and contents 'up'; a move an artifact or a folder", () => {
    assert.deepEqual(folderPatchArg({ name: 'Trips', pinned: true }), { name: 'Trips', pinned: true });
    assert.deepEqual(folderPatchArg({ pinned: false }), { pinned: false });
    for (const bad of [{ parentId: null }, { pinned: 'yes' }, { name: 7 }, { name: 'Trips', etag: '3' }, {}, [], null, 'Trips']) {
      assert.throws(() => folderPatchArg(bad), LibraryError, JSON.stringify(bad));
    }
    assert.deepEqual(folderDeleteArg(undefined), {});
    assert.deepEqual(folderDeleteArg({ etag: '4', contents: 'up' }), { etag: '4', contents: 'up' });
    assert.deepEqual(folderDeleteArg({ etag: undefined }), {});
    for (const bad of [{ contents: 'down' }, { contents: true }, { etag: 4 }, { force: true }, [], 'up']) {
      assert.throws(() => folderDeleteArg(bad), LibraryError, JSON.stringify(bad));
    }
    assert.deepEqual(moveSubjectArg({ kind: 'artifact', id: 'art_abc' }), { kind: 'artifact', id: 'art_abc' });
    assert.deepEqual(moveSubjectArg({ kind: 'folder', id: 'fld_trips00000a' }), { kind: 'folder', id: 'fld_trips00000a' });
    for (const bad of [
      { kind: 'artifact', id: '../daemon.json' },
      { kind: 'folder', id: 'art_abc' },
      { kind: 'file', id: 'art_abc' },
      { kind: 'artifact', id: 'art_abc', to: null },
      { id: 'art_abc' },
      null,
      [],
    ]) {
      assert.throws(() => moveSubjectArg(bad), LibraryError, JSON.stringify(bad));
    }
  });

  it("a folder's description, home page and follow; a new folder's source; a move's digest and publish; only the folder routes", () => {
    assert.deepEqual(folderPatchArg({ instructions: '' }), { instructions: '' }, 'empty clears them');
    assert.deepEqual(folderPatchArg({ instructions: 'x'.repeat(8000) }), { instructions: 'x'.repeat(8000) });
    for (const bad of [42, null, 'x'.repeat(16_001)]) assert.throws(() => folderPatchArg({ instructions: bad }), LibraryError);
    assert.deepEqual(folderPatchArg({ description: 'About', home: 'art_abc', follow: 'auto' }), { description: 'About', home: 'art_abc', follow: 'auto' });
    assert.deepEqual(folderPatchArg({ home: null }), { home: null });
    for (const bad of [{ home: '../x' }, { follow: 'always' }, { description: 3 }, { description: 'x'.repeat(8001) }]) assert.throws(() => folderPatchArg(bad), LibraryError, JSON.stringify(bad).slice(0, 40));
    assert.deepEqual(folderCreateArg({ source: { kind: 'project', project: '/work/deck' }, follow: 'suggest', artifacts: ['art_abc'] }), { source: { kind: 'project', project: '/work/deck' }, follow: 'suggest', artifacts: ['art_abc'] });
    assert.deepEqual(folderCreateArg({ source: { kind: 'session', harness: 'h', session: 's' } }), { source: { kind: 'session', harness: 'h', session: 's' } });
    assert.deepEqual(folderCreateArg(undefined), {});
    for (const bad of [{ source: { kind: 'project' } }, { source: { kind: 'project', project: '/p', extra: 1 } }, { artifacts: ['../x'] }, { parentId: null }, []]) {
      assert.throws(() => folderCreateArg(bad), LibraryError, JSON.stringify(bad));
    }
    assert.deepEqual(moveOptionsArg({ confirm: 'd1', publish: false }), { confirm: 'd1', publish: false });
    assert.deepEqual(moveOptionsArg(undefined), {});
    for (const bad of [{ publish: 'yes' }, { confirm: 3 }, { to: null }]) assert.throws(() => moveOptionsArg(bad), LibraryError, JSON.stringify(bad));
    assert.equal(folderRouteArg('folders.share.status'), 'folders.share.status');
    for (const bad of ['folders.delete', 'sites', 'runtime.update', '', 3]) assert.throws(() => folderRouteArg(bad), LibraryError, String(bad));
  });

  it("a folder route goes with its method; a move's preview reaches the page; the event stream's folder progress is read", async () => {
    const sent: { url: string; method?: string; body: unknown }[] = [];
    const preview = { gains: { people: 0, link: false }, loses: { people: 0, link: false }, from: null, to: 'Trips', digest: 'd1', sites: [{ site: 'a', name: 'A', url: '' }] };
    const stream = [`data: ${JSON.stringify({ type: 'folders/changed' })}\n\n`, `data: ${JSON.stringify({ type: 'folders/progress', id: 'fld_trips00000a', site: 'a', progress: { phase: 'done', artifacts_done: 1, artifacts_total: 1, current: null, error: null, code: null, failures: [], at: '2026-12-05T00:00:00Z' } })}\n`, `\n: ping\n\n`];
    const fetchImpl: typeof fetch = async (url, init) => {
      const route = String(url).split('open-artifacts.')[1]!.split('?')[0];
      sent.push({ url: String(url).replace('http://127.0.0.1:4891/api/open-artifacts.', ''), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (route === 'folders.move') return new Response(JSON.stringify({ code: 'move_preview_required', message: 'Confirm.', preview }), { status: 409 });
      if (route === 'events') {
        const encoder = new TextEncoder();
        return new Response(new ReadableStream({ start: (c) => (stream.forEach((part) => c.enqueue(encoder.encode(part))), c.close()) }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    const client = libraryClient({ state: () => ({ url: 'http://127.0.0.1:4891', token: 'secret' }), fetchImpl });
    await client.folderCall('folders.share.status', { query: { id: 'fld_trips00000a' } });
    await client.folderCall('folders.share', { body: { id: 'fld_trips00000a', site: 'a' } });
    assert.deepEqual(sent.slice(0, 2), [
      { url: 'folders.share.status?id=fld_trips00000a', method: 'GET', body: undefined },
      { url: 'folders.share', method: 'POST', body: { id: 'fld_trips00000a', site: 'a' } },
    ]);
    const refused = await client.folders.move({ kind: 'artifact', id: 'art_abc' }, 'fld_trips00000a', null, { confirm: 'd0', publish: true }).then(
      () => null,
      (error: unknown) => failureReply(error),
    );
    assert.deepEqual(refused, { ok: false, error: 'Confirm.', code: 'move_preview_required', preview });
    assert.deepEqual(sent[2]!.body, { kind: 'artifact', id: 'art_abc', to: 'fld_trips00000a', from: null, confirm: 'd0', publish: true });
    const heard: unknown[] = [];
    await client.folderProgress((event) => heard.push(event), new AbortController().signal);
    assert.deepEqual(heard.map((e) => (e as { type: string; site: string }).site), ['a']);
  });

  it("the folders' calls go to the daemon's folder routes with the token; a refusal keeps the daemon's code over the bridge", async () => {
    const sent: { url: string; method?: string; body: unknown }[] = [];
    const view = { id: 'fld_trips00000a', name: 'Trips', parentId: null, path: [], createdAt: '2026-12-05T00:00:00Z', updatedAt: '2026-12-05T00:00:00Z', pinned: true, etag: '2', shared: false, can: ['add_artifact', 'add_child', 'delete', 'delete_keeps', 'move', 'rename'] };
    let refuse: { status: number; code: string; message: string } | null = null;
    const fetchImpl: typeof fetch = async (url, init) => {
      sent.push({ url: String(url).replace('http://127.0.0.1:4891/api/open-artifacts.', ''), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (refuse) return new Response(JSON.stringify({ code: refuse.code, message: refuse.message }), { status: refuse.status, headers: { 'content-type': 'application/json' } });
      const route = String(url).split('open-artifacts.')[1];
      const body =
        route === 'folders'
          ? { folders: [view], limits: { depth: 8, folders: 1000, children: 1000, name: 200 } }
          : route === 'folders.create' || route === 'folders.update'
            ? { folder: view }
            : route === 'folders.delete'
              ? { moved: { artifacts: 0, folders: 0 } }
              : route === 'folders.move'
                ? { kind: 'artifact', id: 'art_abc', folderId: 'fld_trips00000a' }
                : { id: 'art_new', title: 'Notes', type: 'docs' };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const client = libraryClient({ state: () => ({ url: 'http://127.0.0.1:4891', token: 'secret' }), fetchImpl });
    const list = await client.folders.list();
    assert.deepEqual(list.folders.map((f) => [f.id, f.name, f.pinned, f.etag]), [['fld_trips00000a', 'Trips', true, '2']]);
    assert.equal(list.limits.depth, 8);
    assert.equal((await client.folders.create('Trips', null)).id, 'fld_trips00000a');
    assert.equal((await client.folders.update('fld_trips00000a', { pinned: true }, '2')).pinned, true);
    assert.equal(await client.folders.remove('fld_trips00000a', { contents: 'up' }), true);
    assert.equal(await client.folders.move({ kind: 'artifact', id: 'art_abc' }, 'fld_trips00000a', null), true);
    await client.create({ type: 'docs', title: 'Notes', folderId: 'fld_trips00000a' });
    assert.deepEqual(sent, [
      { url: 'folders', method: 'GET', body: undefined },
      { url: 'folders.create', method: 'POST', body: { name: 'Trips', parentId: null } },
      { url: 'folders.update', method: 'POST', body: { id: 'fld_trips00000a', pinned: true, etag: '2' } },
      { url: 'folders.delete', method: 'POST', body: { id: 'fld_trips00000a', contents: 'up' } },
      { url: 'folders.move', method: 'POST', body: { kind: 'artifact', id: 'art_abc', to: 'fld_trips00000a', from: null } },
      // Filed in the folder the page shows; its files go where new artifacts go.
      { url: 'artifacts.create', method: 'POST', body: { type: 'docs', title: 'Notes', blank: true, folderId: 'fld_trips00000a' } },
    ]);
    // Every code the page says in its own words reaches it as it is: the client's error, then the bridge's answer.
    for (const [status, code] of [
      [400, 'folder_name_invalid'],
      [404, 'not_found'],
      [409, 'folder_limit'],
      [409, 'folder_full'],
      [409, 'folder_depth_limit'],
      [409, 'folder_cycle'],
      [409, 'folder_closed'],
      [409, 'folder_not_empty'],
      [409, 'folder_stale'],
      [409, 'moved_elsewhere'],
    ] as const) {
      refuse = { status, code, message: `refused: ${code}` };
      const failed = await client.folders.move({ kind: 'folder', id: 'fld_trips00000a' }, null).then(
        () => assert.fail(`${code}: it did not fail`),
        (error: unknown) => error,
      );
      assert.ok(failed instanceof LibraryError, code);
      assert.equal(failed.code, code);
      assert.equal(failed.status, status);
      assert.deepEqual(failureReply(failed), { ok: false, error: `refused: ${code}`, code });
    }
  });

  it("the client sends the token itself and throws with the daemon's words; without a connection it sends nothing", async () => {
    const sent: { url: string; auth: string | null; method?: string; body?: BodyInit | null }[] = [];
    const fetchImpl: typeof fetch = async (url, init) => {
      sent.push({ url: String(url), auth: new Headers(init?.headers).get('Authorization'), method: init?.method, body: init?.body });
      return new Response(JSON.stringify({ code: 'not_found', message: 'no such artifact' }), { status: 404, headers: { 'content-type': 'application/json' } });
    };
    const client = libraryClient({ state: () => ({ url: 'http://127.0.0.1:4891', token: 'secret' }), fetchImpl });
    await assert.rejects(client.update('art_a', { title: 'x' }), /no such artifact/);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].auth, 'Bearer secret');
    assert.match(sent[0].url, /^http:\/\/127\.0\.0\.1:4891\/api\/open-artifacts\./);
    const offline = libraryClient({ state: () => null, fetchImpl });
    await assert.rejects(offline.list(), /not connected/);
    assert.equal(sent.length, 1);
  });

  it("a link to import from is the link of an artifact shared to the web or of a claude.ai artifact, trimmed; anything else is invalid_argument", () => {
    const page = 'https://openartifacts.net/a/abcdefghij0123456789';
    assert.equal(linkArg(` ${page}/copy\n`), `${page}/copy`);
    assert.equal(linkArg(page), page);
    assert.equal(linkArg('http://127.0.0.1:8787/a/abcdefghij0123456789/copy'), 'http://127.0.0.1:8787/a/abcdefghij0123456789/copy');
    const canvas = 'https://claude.ai/artifact/Dzm1D2F2hB1Eg4wwGtfua2#page-dcb81aee8d83';
    assert.equal(linkArg(` ${canvas} `), canvas);
    assert.equal(linkArg('https://claude.ai/code/artifact/693e2d4e-459c-4f63-9946-2860cf8628cb'), 'https://claude.ai/code/artifact/693e2d4e-459c-4f63-9946-2860cf8628cb');
    for (const bad of [
      'https://example.com/',
      'http://openartifacts.net/a/abcdefghij0123456789',
      'http://claude.ai/artifact/Dzm1D2F2hB1Eg4wwGtfua2',
      'https://claude.ai/artifact/abc',
      'file:///a/abcdefghij0123456789',
      `${page}?${'x'.repeat(2100)}`,
      '',
      7,
      null,
    ]) {
      assert.throws(
        () => linkArg(bad),
        (error: unknown) => error instanceof LibraryError && error.code === 'invalid_argument' && error.message === 'This is not the link of an artifact shared to the web, or of a design canvas, slide deck, design system or page on claude.ai.',
        String(bad).slice(0, 60),
      );
    }
  });

  it("Import from link posts the url to artifacts.import and answers with the copy; a failure keeps the daemon's code, and so does the bridge's answer", async () => {
    const link = 'https://openartifacts.net/a/abcdefghij0123456789/copy';
    const sent: { url: string; auth: string | null; method?: string; body?: BodyInit | null }[] = [];
    let answer = () =>
      new Response(JSON.stringify({ id: 'art_copy', title: 'Q3', type: 'slides', root: '/x/q3', createdAt: '2026-12-01T00:00:00Z', files: 2, bytes: 10, copied_from: link }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    const fetchImpl: typeof fetch = async (url, init) => {
      sent.push({ url: String(url), auth: new Headers(init?.headers).get('Authorization'), method: init?.method, body: init?.body });
      return answer();
    };
    const client = libraryClient({ state: () => ({ url: 'http://127.0.0.1:4891', token: 'secret' }), fetchImpl });
    const made = await client.importLink(link);
    assert.equal(made.id, 'art_copy');
    assert.equal(made.title, 'Q3');
    assert.equal(made.sessionId, '');
    assert.deepEqual(
      sent.map(({ url, auth, method }) => [url, auth, method]),
      [['http://127.0.0.1:4891/api/open-artifacts.artifacts.import', 'Bearer secret', 'POST']],
    );
    assert.deepEqual(JSON.parse(String(sent[0].body)), { url: link });
    answer = () =>
      new Response(JSON.stringify({ code: 'copy_not_allowed', message: 'The person who shared it does not allow copies of it.' }), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      });
    const failed = await client.importLink(link).then(
      () => assert.fail('it did not fail'),
      (error: unknown) => error,
    );
    assert.ok(failed instanceof LibraryError);
    assert.equal(failed.code, 'copy_not_allowed');
    assert.equal(failed.status, 403);
    // What the page gets over the bridge: the words and the code; an error with no code sends none.
    assert.deepEqual(failureReply(failed), { ok: false, error: 'The person who shared it does not allow copies of it.', code: 'copy_not_allowed' });
    assert.deepEqual(failureReply(new LibraryError('not connected to Open Artifacts')), { ok: false, error: 'not connected to Open Artifacts' });
    assert.deepEqual(failureReply('down'), { ok: false, error: 'down' });
  });

  it("Import from link of a claude.ai canvas answers with the daemon's notes beside the copy; none when it sent none", async () => {
    const link = 'https://claude.ai/artifact/Dzm1D2F2hB1Eg4wwGtfua2#page-dcb81aee8d83';
    const note = 'An upload the canvas names is no longer on claude.ai, so the copy shows it missing: /_blob/gone_1.';
    let notes: string[] | undefined = [note];
    const fetchImpl: typeof fetch = async () =>
      new Response(
        JSON.stringify({ id: 'art_canvas', title: 'Poster', type: 'design', root: '/x/poster', createdAt: '2026-12-01T00:00:00Z', files: 4, bytes: 900, copied_from: 'https://claude.ai/artifact/Dzm1D2F2hB1Eg4wwGtfua2', ...(notes ? { notes } : {}) }),
        { status: 201, headers: { 'content-type': 'application/json' } },
      );
    const client = libraryClient({ state: () => ({ url: 'http://127.0.0.1:4891', token: 'secret' }), fetchImpl });
    const made = await client.importLink(link);
    assert.equal(made.id, 'art_canvas');
    assert.equal(made.type, 'design');
    assert.deepEqual(made.notes, [note]);
    notes = undefined;
    assert.equal('notes' in (await client.importLink(link)), false);
  });

  it("the settings view's routes are its table's, by name; never the runtime's update, which this app runs itself", () => {
    const names = Object.keys(SETTINGS_ROUTES) as SettingsRoute[];
    assert.ok(names.includes('runtime.update'), 'the table no longer has runtime.update: this test asks the wrong thing');
    for (const name of names) {
      if (name === 'runtime.update') assert.throws(() => settingsRouteArg(name), LibraryError);
      else assert.equal(settingsRouteArg(name), name);
    }
    const others = ['artifacts.list', 'artifacts.delete', 'types.nope', 'models', '../daemon.json', 'models.list ', 'MODELS.LIST', 'constructor', '__proto__', 'toString', '', 7, null, undefined, {}, ['models.list']];
    for (const bad of others) assert.throws(() => settingsRouteArg(bad), LibraryError, String(bad));
  });

  it('a settings call carries string query values and a JSON body, nothing else', () => {
    assert.deepEqual(settingsCallArg(undefined), {});
    assert.deepEqual(settingsCallArg(null), {});
    assert.deepEqual(settingsCallArg({ query: { provider: 'claude-code', refresh: '1' } }), { query: { provider: 'claude-code', refresh: '1' } });
    assert.deepEqual(settingsCallArg({ body: { id: 'x', limit: 3 } }), { body: { id: 'x', limit: 3 } });
    assert.deepEqual(settingsCallArg({ query: {}, body: null }), { query: {}, body: null });
    for (const bad of ['models.list', 3, [], { query: 'a=1' }, { query: ['a'] }, { query: { refresh: 1 } }, { query: { a: null } }, { query: null }]) {
      assert.throws(() => settingsCallArg(bad), LibraryError, JSON.stringify(bad));
    }
  });

  it("a settings call goes with its table's method and the token: a GET with its query, a POST with its body ({} by default)", async () => {
    const sent: { url: URL; auth: string | null; method?: string; type: string | null; body?: BodyInit | null }[] = [];
    let answer: { status: number; json: unknown } = { status: 200, json: { ok: true } };
    const fetchImpl: typeof fetch = async (url, init) => {
      const headers = new Headers(init?.headers);
      sent.push({ url: new URL(String(url)), auth: headers.get('Authorization'), method: init?.method, type: headers.get('Content-Type'), body: init?.body });
      return new Response(JSON.stringify(answer.json), { status: answer.status, headers: { 'content-type': 'application/json' } });
    };
    const client = libraryClient({ state: () => ({ url: 'http://127.0.0.1:4891', token: 'secret' }), fetchImpl });
    const gets = (Object.keys(SETTINGS_ROUTES) as SettingsRoute[]).filter((name) => SETTINGS_ROUTES[name] === 'GET');
    const posts = (Object.keys(SETTINGS_ROUTES) as SettingsRoute[]).filter((name) => SETTINGS_ROUTES[name] === 'POST');
    assert.ok(gets.length && posts.length);
    for (const name of [...gets, ...posts]) {
      sent.length = 0;
      assert.deepEqual(await client.settings(name), { ok: true });
      assert.equal(sent.length, 1, name);
      assert.equal(sent[0].method, SETTINGS_ROUTES[name], name);
      assert.equal(sent[0].auth, 'Bearer secret', name);
      assert.equal(sent[0].url.pathname, `/api/open-artifacts.${name}`, name);
      if (SETTINGS_ROUTES[name] === 'GET') assert.equal(sent[0].body, undefined, name);
      else assert.equal(sent[0].body, '{}', name);
    }

    sent.length = 0;
    await client.settings(gets[0], { query: { provider: 'codex', refresh: '1' }, body: { ignored: true } });
    assert.equal(sent[0].method, 'GET');
    assert.equal(sent[0].url.searchParams.get('provider'), 'codex');
    assert.equal(sent[0].url.searchParams.get('refresh'), '1');
    assert.equal(sent[0].body, undefined, 'a GET carries no body');

    sent.length = 0;
    await client.settings(posts[0], { body: { id: 'src_1', on: false } });
    assert.equal(sent[0].method, 'POST');
    assert.equal(sent[0].type, 'application/json');
    assert.deepEqual(JSON.parse(String(sent[0].body)), { id: 'src_1', on: false });

    answer = { status: 403, json: { code: 'not_granted', message: 'Testing a model source is for the person to decide' } };
    await assert.rejects(client.settings(posts[0], { body: {} }), (error: unknown) => {
      assert.ok(error instanceof LibraryError);
      assert.equal(error.message, 'Testing a model source is for the person to decide');
      return true;
    });
  });
});

describe('the service panel and the runtime, as the page is sent them', async () => {
  const { appsView, daemonView, doctorView, serversView } = await import('../src/service.ts');
  const { newer, statusView, RuntimeUpdates } = await import('../src/runtime.ts');
  const { libraryDefaultFolder, newArtifactFolder, slugify } = await import('../src/folders.ts');
  const { validSetting } = await import('../src/settings.ts');

  it('the daemon is picked field by field: never its token', () => {
    const state = {
      url: 'http://127.0.0.1:4891',
      port: 4891,
      pid: 12,
      token: 'secret-token',
      version: '0.14.6',
      startedAt: '2026-11-25T00:00:00Z',
      extra: 'x',
    };
    const view = daemonView(state);
    assert.deepEqual(view, { version: '0.14.6', address: '127.0.0.1:4891', port: 4891, pid: 12, startedAt: '2026-11-25T00:00:00Z' });
    assert.equal(JSON.stringify(view).includes('secret-token'), false);
    assert.equal(daemonView(null), null);
  });

  it('the apps connected: one row per connection, this one marked, sessions counted', () => {
    const answer = {
      harnesses: [{ name: 'claude-code', title: 'Claude Code', token: 'no' }],
      adapters: [
        { id: 'c1', harness: 'open-artifacts-desktop', sessions: [] },
        { id: 'c2', harness: 'claude-code', sessions: [{ id: 's1' }, { id: 's2' }], polling: true, token: 'no' },
        { harness: 'broken' },
      ],
    };
    assert.deepEqual(appsView(answer, 'c1'), [
      { connection: 'c1', harness: 'open-artifacts-desktop', title: 'open-artifacts-desktop', sessions: 0, polling: false, self: true },
      { connection: 'c2', harness: 'claude-code', title: 'Claude Code', sessions: 2, polling: true, self: false },
    ]);
    assert.deepEqual(serversView({ servers: [{ type: 'docs', state: 'running', pid: 7, restarts: 1, port: 1, secret: 'x' }] }), [
      { type: 'docs', state: 'running', pid: 7, restarts: 1, error: null },
    ]);
    assert.deepEqual(doctorView({ ok: true, counts: { ok: 1 }, findings: [{ id: 'a', status: 'ok', message: 'fine', env: 'x' }] }), {
      ok: true,
      findings: [{ id: 'a', status: 'ok', message: 'fine' }],
      counts: { ok: 1, warn: 0, fail: 0, 'n/a': 0 },
    });
  });

  it('runtime versions compare as x.y.z, a pre-release before its release; the status is picked', () => {
    assert.equal(newer('0.15.0', '0.14.6'), true);
    assert.equal(newer('0.14.6', '0.14.6'), false);
    assert.equal(newer('0.14.10', '0.14.9'), true);
    assert.equal(newer('0.15.0-rc.1', '0.15.0'), false);
    assert.equal(newer('0.15.0', '0.15.0-rc.1'), true);
    const view = statusView({
      running: '0.14.6',
      policy: { update: 'prompt', source: 'adapter' },
      check: { at: 't', available: 'not a version' },
      pending: '0.15.0',
      token: 'x',
    });
    assert.deepEqual(view, {
      running: '0.14.6',
      selected: null,
      policy: { update: 'prompt', source: 'adapter' },
      pin: null,
      check: { at: 't', available: null, error: null },
      pending: '0.15.0',
    });
  });

  it('a runtime check with missing or malformed JSON reports failure even when the CLI exits zero', async () => {
    for (const stdout of ['', 'not JSON', 'null', 'false', '0']) {
      const runtime = new RuntimeUpdates({
        harness: {
          connected: true,
          runtime: {
            status: async () => {
              throw new Error('not running');
            },
            update: async () => {
              throw new Error('unused');
            },
          },
        },
        runtimeDir: '/runtime',
        profile: { home: '/test-home', port: 4891 },
        carried: '0.15.0',
        cli: async () => ({ code: 0, stdout, stderr: '' }),
      });
      runtime.status = statusView({ running: '0.15.0', policy: { update: 'prompt' } });
      await assert.rejects(runtime.check(), /runtime status exited 0/, JSON.stringify(stdout));
      assert.equal(runtime.view().failure?.act, 'checking');
      assert.equal(runtime.view().busy, null);
    }
  });

  it('the folder for new artifacts: an absolute folder or the default; names as the daemon makes them', () => {
    assert.equal(validSetting('artifactsFolder', ''), true);
    // Absolute and written as the system writes it (`D:\Users\someone\Work` on Windows).
    assert.equal(validSetting('artifactsFolder', resolve('/Users/someone/Work')), true);
    assert.equal(validSetting('artifactsFolder', 'relative/path'), false);
    assert.equal(validSetting('artifactsFolder', '/a/../b'), false);
    assert.equal(validSetting('artifactsFolder', '/a\0b'), false);
    assert.equal(validSetting('artifactsFolder', 7), false);
    assert.equal(slugify('Tide Tables, 2027!'), 'tide-tables-2027');
    assert.equal(slugify('渡轮笔记'), '渡轮笔记');
    assert.equal(slugify('Café'), 'cafe');
    assert.equal(slugify('!!!'), 'artifact');
    const base = mkdtempSync(join(tmpdir(), 'oa-unit-folders-'));
    try {
      assert.equal(newArtifactFolder(base, 'Ferry'), join(base, 'ferry'));
      // An empty folder of that name is used; one with something in it is not.
      mkdirSync(join(base, 'ferry'));
      assert.equal(newArtifactFolder(base, 'Ferry'), join(base, 'ferry'));
      writeFileSync(join(base, 'ferry', 'x'), '');
      assert.equal(newArtifactFolder(base, 'Ferry'), join(base, 'ferry-2'));
      // The library's default folder: the home's settings.json, else the workspace the app gives its daemon, else
      // ~/OpenArtifacts.
      const home = join(base, 'home');
      mkdirSync(home);
      assert.equal(libraryDefaultFolder(home, { userHome: '/u' }), resolve('/u', 'OpenArtifacts', 'artifacts'));
      assert.equal(libraryDefaultFolder(home, { workspace: `${home}-workspace`, userHome: '/u' }), join(`${home}-workspace`, 'artifacts'));
      writeFileSync(join(home, 'settings.json'), JSON.stringify({ homeWorkspace: '~/Mine', artifactsDir: 'made' }));
      assert.equal(libraryDefaultFolder(home, { workspace: `${home}-workspace`, userHome: '/u' }), resolve('/u', 'Mine', 'made'));
      // Nothing saved: ~/OpenArtifact, the folder before 0.23, while ~/OpenArtifacts is not there; then the new one.
      const user = join(base, 'user');
      const plain = join(base, 'plain-home');
      mkdirSync(plain);
      mkdirSync(join(user, 'OpenArtifact'), { recursive: true });
      assert.equal(libraryDefaultFolder(plain, { userHome: user }), join(user, 'OpenArtifact', 'artifacts'));
      mkdirSync(join(user, 'OpenArtifacts'));
      assert.equal(libraryDefaultFolder(plain, { userHome: user }), join(user, 'OpenArtifacts', 'artifacts'));
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

// ---- stage 1.5: downloads, offline, the menu, Move Files To… ----
const { downloadAllowed, freeTarget, safeName, downloadsFolder } = await import('../src/downloads.ts');
const { onThisComputer } = await import('../src/offline.ts');
const { accessKey, menuTemplate, newGroups, templateCommands } = await import('../src/menu.ts');
const { moveArtifact, moveTarget } = await import('../src/move.ts');
const { APP_WORDS, PLATFORM_WORDS, wordsFor } = await import('../renderer/src/words.ts');

describe("the app's words beside the page's", async () => {
  const { APP_WORDS } = await import('../renderer/src/words.ts');
  const page = await import('@openartifactsai/library-page/words');

  it("none of the app's keys is one of the page's (the settings view's too): the page's words stay its own", () => {
    for (const [lang, app, own] of [
      ['zh', APP_WORDS.zh, page.zh],
      ['en', APP_WORDS.en, page.en],
    ] as const) {
      const shadowed = Object.keys(app).filter((key) => Object.hasOwn(own, key));
      assert.deepEqual(shadowed, [], `${lang}: ${shadowed.join(', ')}`);
      for (const key of [...Object.keys(page.SETTINGS_ZH), 'settings', 'tab.artifacts', 'tab.label']) assert.equal(wordsFor(lang)(key), (own as Record<string, string>)[key], key);
    }
  });

  it("Move files to… (the artifact's folder on disk) is named apart from the page's Move to (a library folder)", () => {
    assert.equal(wordsFor('en')('card.move'), 'Move files to…');
    assert.equal(wordsFor('zh')('card.move'), '移动文件到…');
    assert.equal(wordsFor('en')('menu.move'), 'Move Files To…');
    assert.equal(wordsFor('zh')('menu.move'), '移动文件到…');
    for (const lang of ['en', 'zh']) assert.notEqual(wordsFor(lang)('card.move'), wordsFor(lang)('folder.moveTo'), lang);
  });

  it("the settings view's own sections have their names and lines in both languages", () => {
    for (const key of ['settings.general', 'settings.artifacts', 'settings.serviceUpdates', 'settings.advanced', 'settings.generalSub', 'settings.artifactsSub', 'settings.serviceSub', 'settings.advancedSub']) {
      assert.ok(Object.hasOwn(APP_WORDS.zh, key) && Object.hasOwn(APP_WORDS.en, key), key);
    }
    assert.equal(wordsFor('zh')('settings.serviceUpdates'), '服务与更新');
    assert.equal(wordsFor('en')('settings.serviceUpdates'), 'Service & updates');
  });
});

describe('release notes for the library page', () => {
  const note = (version: string) => `## [${version}] - 2026-12-01\n\nRelease ${version}.\n\n### Fixed\n\n- ${version}\n\n`;
  const carriedFile = () => {
    const dir = mkdtempSync(join(tmpdir(), 'oa-desktop-changelog-'));
    const file = join(dir, 'CHANGELOG.md');
    writeFileSync(file, `# Changelog\n\n${note('0.21.2')}${note('0.21.1')}`);
    return { dir, file };
  };
  const versionsOf = (rows: { version: string }[]) => rows.map((r) => r.version);

  it('the version is the runtime that runs, else the carried one; its notes come from the copy the app carries', async () => {
    const { dir, file } = carriedFile();
    try {
      let running: string | null = null;
      const read = desktopChangelog({
        file,
        versions: () => ({ running, carried: '0.21.2', available: null }),
        fetcher: async () => assert.fail('nothing to ask the web for'),
      });
      const before = await read(true);
      assert.equal(before.version, '0.21.2');
      assert.deepEqual(versionsOf(before.releases), ['0.21.2', '0.21.1']);
      assert.deepEqual(before.upcoming, []);
      running = '0.21.1';
      assert.deepEqual(versionsOf((await read(false)).releases), ['0.21.1']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a runtime newer than the copy, and an offered one, are asked for at the repository; a failure falls back to the copy', async () => {
    const { dir, file } = carriedFile();
    try {
      const asked: string[] = [];
      const web = `${note('0.22.0')}${note('0.21.3')}${note('0.21.2')}`;
      const read = desktopChangelog({
        file,
        versions: () => ({ running: '0.21.3', carried: '0.21.2', available: '0.22.0' }),
        sources: (version) => [`https://notes.test/v${version}`],
        fetcher: async (url) => {
          asked.push(url);
          return new Response(web);
        },
      });
      const answer = await read(true);
      assert.equal(answer.version, '0.21.3');
      assert.deepEqual(versionsOf(answer.releases), ['0.21.3', '0.21.2']);
      assert.deepEqual(versionsOf(answer.upcoming), ['0.22.0']);
      assert.deepEqual(asked, ['https://notes.test/v0.21.3', 'https://notes.test/v0.22.0']);
      // What answered is kept.
      await read(true);
      assert.equal(asked.length, 2);

      const offline = desktopChangelog({
        file,
        versions: () => ({ running: '0.21.3', carried: '0.21.2', available: '0.22.0' }),
        sources: null,
        fetcher: async () => assert.fail('asks nowhere'),
      });
      const fallback = await offline(true);
      assert.equal(fallback.version, '0.21.3');
      assert.deepEqual(versionsOf(fallback.releases), ['0.21.2', '0.21.1']);
      assert.deepEqual(fallback.upcoming, []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('OPEN_ARTIFACTS_RELEASE_NOTES: off asks nowhere, a URL with {version} only there, unset the repository', () => {
    assert.equal(releaseNotesSources('off'), null);
    assert.deepEqual(present(releaseNotesSources('http://127.0.0.1:9/{version}/CHANGELOG.md'))('1.2.3'), ['http://127.0.0.1:9/1.2.3/CHANGELOG.md']);
    assert.match(present(releaseNotesSources(undefined))('1.2.3')[0]!, /open-artifacts@v1\.2\.3\/CHANGELOG\.md$/);
    assert.match(present(releaseNotesSources('nonsense'))('1.2.3')[0]!, /open-artifacts@v1\.2\.3\//);
  });
});

describe('downloads', () => {
  const allowlist = new OriginAllowlist();
  allowlist.setDaemon('http://127.0.0.1:4891');
  allowlist.fromDaemon({ origins: ['http://docs.localhost:4891'] });

  it('saves what the views may show, a blob made by such a page, and a data: address from one', () => {
    assert.equal(downloadAllowed('http://127.0.0.1:4891/api/open-artifacts.artifact.archive?id=x', allowlist), true);
    assert.equal(downloadAllowed('blob:http://127.0.0.1:4891/2f1c-uuid', allowlist), true);
    assert.equal(downloadAllowed('data:text/plain,hi', allowlist, 'http://127.0.0.1:4891/a/art_x'), true);
  });

  it('cancels another loopback server, the web, file:, an opaque blob, and a data: address from elsewhere', () => {
    assert.equal(downloadAllowed('http://127.0.0.1:9999/file.txt', allowlist), false);
    assert.equal(downloadAllowed('https://example.com/file.zip', allowlist), false);
    assert.equal(downloadAllowed('file:///etc/hosts', allowlist), false);
    assert.equal(downloadAllowed('blob:null/abc', allowlist), false);
    assert.equal(downloadAllowed('blob:https://example.com/abc', allowlist), false);
    assert.equal(downloadAllowed('data:text/plain,hi', allowlist, 'https://example.com/'), false);
    assert.equal(downloadAllowed('data:text/plain,hi', allowlist), false);
  });

  it('names: no folders or forbidden characters; a taken name gets (2), (3)…', () => {
    assert.equal(safeName('../../etc/passwd'), 'passwd');
    assert.equal(safeName('ab:c*d?.txt'), 'ab_c_d_.txt');
    // On Windows `a:` is a drive, and a drive is a folder too.
    assert.equal(safeName('a:b*c?.txt'), process.platform === 'win32' ? 'b_c_.txt' : 'a_b_c_.txt');
    assert.equal(safeName('.hidden'), 'hidden');
    assert.equal(safeName(''), 'download');
    const dir = mkdtempSync(join(tmpdir(), 'oa-dl-'));
    try {
      assert.equal(freeTarget(dir, 'Notes.md'), join(dir, 'Notes.md'));
      writeFileSync(join(dir, 'Notes.md'), 'x');
      assert.equal(freeTarget(dir, 'Notes.md'), join(dir, 'Notes (2).md'));
      writeFileSync(join(dir, 'Notes (2).md'), 'x');
      assert.equal(freeTarget(dir, 'Notes.md', new Set([join(dir, 'Notes (3).md')])), join(dir, 'Notes (4).md'));
      assert.equal(freeTarget(dir, 'folder'), join(dir, 'folder'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    assert.equal(downloadsFolder('/Users/someone'), join('/Users/someone', 'Downloads'));
  });
});

describe('offline', () => {
  it('this computer: localhost, *.localhost, 127/8, ::1, and what is not a network address', () => {
    for (const url of [
      'http://localhost:3000/',
      'http://docs.localhost:4891/x',
      'http://127.0.0.1:4891/',
      'http://127.9.9.9/',
      'ws://127.0.0.1:1/',
      'http://[::1]:80/',
      'file:///tmp/x',
      'blob:http://127.0.0.1/x',
      'data:text/plain,x',
      'devtools://devtools/x',
      'oa-thumbnail://artifact/x',
      'not a url',
    ]) {
      assert.equal(onThisComputer(url), true, url);
    }
  });
  it('everything else leaves it', () => {
    for (const url of [
      'https://example.com/',
      'http://192.168.1.2/',
      'http://10.0.0.1/',
      'https://fonts.googleapis.com/css',
      'wss://example.com/',
      'http://127.0.0.1.example.com/',
      'http://localhost.example.com/',
    ]) {
      assert.equal(onThisComputer(url), false, url);
    }
  });
});

describe('the menu bar', () => {
  const types = ['docs', 'sheets', 'whiteboard', 'slides', 'design-system', 'design', 'data', 'motion', 'page', 'my-own'].map((id) => ({ id, title: id }));
  const build = (locale: string, opts: Partial<MenuOptions> = {}) => menuTemplate({ t: wordsFor(locale), types, run: () => {}, platform: 'darwin', ...opts });
  const sub = (template: DesktopMenuItem[], label: string): DesktopMenuItem[] => {
    const items = present(template.find((m) => m.label === label)).submenu;
    assert.ok(Array.isArray(items));
    return items;
  };

  it('has the app, File, Edit, View, Window and Help menus, in English and in Chinese', () => {
    assert.deepEqual(
      build('en').map((m) => m.label),
      ['Open Artifacts', 'File', 'Edit', 'View', 'Window', 'Help'],
    );
    assert.deepEqual(
      build('zh').map((m) => m.label),
      ['Open Artifacts', '文件', '编辑', '显示', '窗口', '帮助'],
    );
    // Move Files To… moves the artifact's folder on disk: named apart from the library page's Move to (a library folder).
    assert.equal(present(sub(build('zh'), '文件').find((i) => i.id === 'move')).label, '移动文件到…');
    assert.equal(present(sub(build('en'), 'File').find((i) => i.id === 'move')).label, 'Move Files To…');
    assert.equal(present(sub(build('en'), 'File').find((i) => i.id === 'reveal')).label, 'Show Artifact Folder in Finder');
  });

  it("File ▸ New lists the types in the new-artifact dialog's groups and order, with its names", () => {
    const groups = newGroups(types);
    assert.deepEqual(
      groups.blank.map((t) => t.id),
      ['docs', 'sheets', 'whiteboard', 'slides', 'design-system'],
    );
    assert.deepEqual(
      groups.agent.map((t) => t.id),
      ['design', 'data', 'motion', 'page', 'my-own'],
    );
    const items = present(present(sub(build('en'), 'File').find((i) => i.id === 'new')).submenu);
    assert.deepEqual(
      items.filter((i) => i.id).map((i) => i.id),
      [...groups.blank, ...groups.agent].map((t) => `new:${t.id}`),
    );
    assert.equal(items[0].label, wordsFor('en')('group.blank'));
    assert.equal(items[0].enabled, false);
    assert.equal(present(items.find((i) => i.id === 'new:docs')).label, wordsFor('en')('type.docs'));
    assert.equal(present(items.find((i) => i.id === 'new:page')).label, 'Page');
  });

  it("every item of the app's own is a named command; the rest are macOS roles", () => {
    const template = build('en');
    const names = templateCommands(template);
    for (const name of [
      'about',
      'settings',
      'agents',
      'new-dialog',
      'open-folder',
      'import',
      'import-link',
      'reveal',
      'move',
      'close-tab',
      'edit:undo',
      'edit:redo',
      'edit:cut',
      'edit:copy',
      'edit:paste',
      'edit:select-all',
      'reload',
      'toggle-sidebar',
      'zoom-reset',
      'zoom-in',
      'zoom-out',
      'fullscreen',
      'previous-tab',
      'next-tab',
      'logs',
      'doctor',
    ]) {
      assert.ok(names.includes(name), name);
    }
    const roles: string[] = [];
    const walk = (items: DesktopMenuItem[]) => items.forEach((i) => (i.role && roles.push(i.role), Array.isArray(i.submenu) && walk(i.submenu)));
    walk(template);
    assert.deepEqual(roles.sort(), ['front', 'help', 'hide', 'hideOthers', 'minimize', 'quit', 'services', 'unhide', 'windowMenu', 'zoom'].sort());
    const ran: [string, unknown][] = [];
    const clicking = menuTemplate({ t: wordsFor('en'), types, run: (name: string, arg) => ran.push([name, arg]), platform: 'darwin' });
    present(present(present(present(sub(clicking, 'File').find((i) => i.id === 'new')).submenu).find((i) => i.id === 'new:sheets')).click)();
    present(present(sub(clicking, 'File').find((i) => i.id === 'close-tab')).click)();
    assert.deepEqual(ran, [
      ['new:sheets', 'sheets'],
      ['close-tab', undefined],
    ]);
  });

  it('File has Import from Link… after Import…, in English and in Chinese; it runs the import-link command', () => {
    const ids = (template: DesktopMenuItem[], label: string) =>
      sub(template, label)
        .filter((i) => i.type !== 'separator')
        .map((i) => i.id);
    const en = build('en');
    assert.deepEqual(ids(en, 'File').slice(2, 5), ['open-folder', 'import', 'import-link']);
    assert.equal(present(sub(en, 'File').find((i) => i.id === 'import-link')).label, 'Import from Link…');
    assert.equal(present(sub(build('zh'), '文件').find((i) => i.id === 'import-link')).label, '从链接导入…');
    assert.equal(present(sub(en, 'File').find((i) => i.id === 'import-link')).accelerator, undefined);
    const ran: [string, unknown][] = [];
    const clicking = menuTemplate({ t: wordsFor('en'), types, run: (name: string, arg) => ran.push([name, arg]), platform: 'darwin' });
    present(present(sub(clicking, 'File').find((i) => i.id === 'import-link')).click)();
    assert.deepEqual(ran, [['import-link', undefined]]);
  });

  it('greys out what needs an artifact in front, with the macOS shortcuts', () => {
    const template = build('en', { enabled: (name: string) => !['reveal', 'move', 'close-tab', 'reload'].includes(name) });
    const file = sub(template, 'File');
    for (const id of ['reveal', 'move', 'close-tab']) assert.equal(present(file.find((i) => i.id === id)).enabled, false, id);
    assert.equal(present(sub(template, 'View').find((i) => i.id === 'reload')).enabled, false);
    assert.equal(present(file.find((i) => i.id === 'open-folder')).enabled, true);
    assert.equal(present(file.find((i) => i.id === 'close-tab')).accelerator, 'CmdOrCtrl+W');
    assert.equal(present(file.find((i) => i.id === 'new-dialog')).accelerator, 'CmdOrCtrl+N');
    assert.equal(present(sub(template, 'View').find((i) => i.id === 'zoom-in')).accelerator, 'CmdOrCtrl+=');
    assert.equal(present(sub(template, 'Open Artifacts').find((i) => i.id === 'settings')).accelerator, 'CmdOrCtrl+,');
  });

  it('on Windows: no app menu, access keys, Settings and Agent plugins in File, About in Help, Exit, Windows shortcuts', () => {
    const win = (locale: string) => build(locale, { t: wordsFor(locale, 'win32'), platform: 'win32' });
    const ids = (template: DesktopMenuItem[], label: string) =>
      sub(template, label)
        .filter((i) => i.type !== 'separator')
        .map((i) => i.id ?? i.role);
    const en = win('en');
    assert.deepEqual(
      en.map((m) => m.label),
      ['&File', '&Edit', '&View', '&Window', '&Help'],
    );
    assert.deepEqual(
      win('zh').map((m) => m.label),
      ['文件(&F)', '编辑(&E)', '查看(&V)', '窗口(&W)', '帮助(&H)'],
    );
    // Settings and Agent plugins have no app menu to live in; Install as App… and app updates are macOS-only.
    assert.deepEqual(ids(en, '&File'), ['new', 'new-dialog', 'open-folder', 'import', 'import-link', 'reveal', 'move', 'settings', 'agents', 'close-tab', 'quit']);
    assert.deepEqual(ids(en, '&Window'), ['minimize', 'previous-tab', 'next-tab']);
    assert.deepEqual(ids(en, '&Help'), ['logs', 'doctor', 'about']);
    const file = sub(en, '&File');
    assert.equal(present(file.find((i) => i.role === 'quit')).label, 'E&xit');
    assert.equal(present(sub(win('zh'), '文件(&F)').find((i) => i.role === 'quit')).label, '退出(&X)');
    assert.equal(present(file.find((i) => i.id === 'reveal')).label, 'Show Artifact Folder in File Explorer');
    assert.equal(present(file.find((i) => i.id === 'settings')).accelerator, 'Ctrl+,');
    const edit = sub(en, '&Edit');
    assert.equal(present(edit.find((i) => i.id === 'edit:redo')).accelerator, 'Ctrl+Y');
    assert.equal(present(edit.find((i) => i.id === 'edit:paste-plain')).accelerator, 'Ctrl+Shift+V');
    assert.equal(present(edit.find((i) => i.id === 'edit:paste-plain')).label, 'Paste as Plain Text');
    assert.equal(present(sub(win('zh'), '编辑(&E)').find((i) => i.id === 'edit:copy')).label, '复制');
    assert.equal(present(sub(en, '&View').find((i) => i.id === 'fullscreen')).accelerator, 'F11');
    assert.equal(present(sub(en, '&Window').find((i) => i.id === 'next-tab')).accelerator, 'Ctrl+Tab');
    assert.equal(present(sub(en, '&Window').find((i) => i.id === 'previous-tab')).accelerator, 'Ctrl+Shift+Tab');
    // Only roles Windows has: no Services, Hide, Zoom or Bring All to Front.
    const roles: string[] = [];
    const walk = (items: DesktopMenuItem[]) => items.forEach((i) => (i.role && roles.push(i.role), Array.isArray(i.submenu) && walk(i.submenu)));
    walk(en);
    assert.deepEqual(roles.sort(), ['minimize', 'quit']);
    for (const name of templateCommands(en)) assert.ok(!['install-app', 'check-updates'].includes(name), name);
    // Linux: the same menus with its own shortcut for Redo.
    const linux = build('en', { platform: 'linux' });
    assert.equal(present(sub(linux, '&Edit').find((i) => i.id === 'edit:redo')).accelerator, 'Shift+CmdOrCtrl+Z');
    assert.equal(present(sub(linux, '&File').find((i) => i.role === 'quit')).label, 'Quit Open Artifacts');
  });

  it('access keys: the letter in the word, else after it', () => {
    assert.equal(accessKey('File', 'F'), '&File');
    assert.equal(accessKey('Exit', 'x'), 'E&xit');
    assert.equal(accessKey('文件', 'F'), '文件(&F)');
  });
});

describe("Windows' words", () => {
  it("say File Explorer, this PC and Exit where macOS says the Finder, this Mac and Quit; the Mac's are unchanged", () => {
    const winEn = wordsFor('en', 'win32');
    const winZh = wordsFor('zh', 'win32');
    for (const key of ['settings.reveal', 'card.reveal', 'notice.reveal', 'installApp.reveal', 'agents.reveal']) {
      assert.equal(winEn(key), 'Show in File Explorer', key);
      assert.equal(winZh(key), '在文件资源管理器中显示', key);
      assert.equal(wordsFor('en')(key), 'Show in Finder', key);
      assert.equal(wordsFor('en', 'darwin')(key), 'Show in Finder', key);
    }
    assert.equal(winEn('servers.local'), 'This PC');
    assert.equal(winZh('servers.local'), '本机');
    assert.equal(winEn('menu.quit', { app: 'Open Artifacts' }), 'Exit');
    assert.equal(wordsFor('en', 'linux')('menu.quit', { app: 'Open Artifacts' }), 'Quit Open Artifacts');
    assert.match(winEn('missing.body'), /File Explorer/);
  });

  it('every word of Windows is one of the app’s keys, in its language', () => {
    for (const [platform, words] of Object.entries(PLATFORM_WORDS)) {
      for (const lang of ['zh', 'en'] as const) {
        for (const key of Object.keys(words?.[lang] ?? {})) assert.ok(Object.hasOwn(APP_WORDS[lang], key), `${platform} ${lang} ${key}`);
      }
    }
  });
});

describe('Move Files To…', () => {
  const setup = () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oa-move-')));
    const root = join(dir, 'lib', 'Ferry notes');
    mkdirSync(join(root, 'doc'), { recursive: true });
    writeFileSync(join(root, '.artifact.json'), JSON.stringify({ id: 'art_x' }));
    writeFileSync(join(root, 'doc', 'a.md'), 'The ferry');
    mkdirSync(join(dir, 'into'));
    return { dir, root };
  };

  it('renames the folder into the one chosen, then tells the library', async () => {
    const { dir, root } = setup();
    try {
      const told: [string, string][] = [];
      const library = { record: async () => ({ root }), relocate: async (id: string, folder: string) => told.push([id, folder]) };
      const out = await moveArtifact({ library, id: 'art_x', into: join(dir, 'into') });
      assert.deepEqual(out, { from: root, to: join(dir, 'into', 'Ferry notes'), moved: true });
      assert.equal(existsSync(root), false);
      assert.equal(readFileSync(join(dir, 'into', 'Ferry notes', 'doc', 'a.md'), 'utf8'), 'The ferry');
      assert.deepEqual(told, [['art_x', join(dir, 'into', 'Ferry notes')]]);
      // A name taken there: (2).
      mkdirSync(join(dir, 'into', 'Other'));
      assert.equal(moveTarget(join(dir, 'x', 'Other'), join(dir, 'into')), join(dir, 'into', 'Other (2)'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('puts the folder back when the library refuses, and refuses a folder inside itself or one that is not there', async () => {
    const { dir, root } = setup();
    try {
      const library = {
        record: async () => ({ root }),
        relocate: async () => {
          throw new Error('conflict');
        },
      };
      await assert.rejects(moveArtifact({ library, id: 'art_x', into: join(dir, 'into') }), /conflict/);
      assert.equal(readFileSync(join(root, 'doc', 'a.md'), 'utf8'), 'The ferry');
      assert.equal(existsSync(join(dir, 'into', 'Ferry notes')), false);
      const ok = { record: async () => ({ root }), relocate: async () => {} };
      await assert.rejects(moveArtifact({ library: ok, id: 'art_x', into: join(root, 'doc') }), /into itself/);
      await assert.rejects(moveArtifact({ library: ok, id: 'art_x', into: join(dir, 'missing') }), /not a folder/);
      await assert.rejects(moveArtifact({ library: ok, id: 'art_x', into: 'relative' }), /absolute/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('open-artifacts:// links', async () => {
  const { linkedArtifact, opensOf, isLink } = await import('../src/links.ts');
  const ID = 'docs-7f3a9c';

  it('only open-artifacts://artifact/<id> is taken, with an id idArg accepts', () => {
    assert.equal(linkedArtifact(`open-artifacts://artifact/${ID}`), ID);
    assert.equal(linkedArtifact(`OPEN-ARTIFACTS://artifact/${ID}`), ID);
    for (const refused of [
      'open-artifacts://artifact/',
      `open-artifacts://artifact/${ID}/`,
      `open-artifacts://artifact/${ID}?x=1`,
      `open-artifacts://artifact/${ID}#top`,
      `open-artifacts://type/docs`,
      `open-artifacts://artifact/a/b`,
      `open-artifacts:artifact/${ID}`,
      `open-artifacts://artifact/..%2F..`,
      'open-artifacts://artifact/has space',
      `https://example.com/artifact/${ID}`,
      `open-artifacts://artifact/${'x'.repeat(400)}`,
      null,
      42,
    ]) {
      assert.equal(linkedArtifact(refused), null, String(refused));
    }
  });

  it("a start's arguments: --open <ref>, --open=<ref> and bare links, in order; bad links are refused", () => {
    assert.ok(isLink('open-artifacts://x') && !isLink('--open'));
    const out = opensOf([
      '--home',
      '/h',
      '--open',
      ID,
      `open-artifacts://artifact/b-1`,
      '--open=c-2',
      'open-artifacts://nope',
      '--open',
      'open-artifacts://artifact/d?x',
    ]);
    assert.deepEqual(out.refs, [ID, 'b-1', 'c-2']);
    assert.deepEqual(out.refused, ['open-artifacts://nope', 'open-artifacts://artifact/d?x']);
    assert.deepEqual(opensOf(undefined), { refs: [], refused: [] });
    assert.deepEqual(opensOf(['--open']).refs, []);
  });

  it('the app never registers the scheme: no setAsDefaultProtocolClient, no lsregister in its source', () => {
    for (const dir of ['src', 'scripts']) {
      for (const name of readdirSync(join(import.meta.dirname, '..', dir))) {
        if (!/\.(?:[cm]?ts|tsx)$/.test(name)) continue;
        const text = readFileSync(join(import.meta.dirname, '..', dir, name), 'utf8')
          .split('\n')
          .filter((line) => !/^\s*(\*|\/\/)/.test(line))
          .join('\n');
        assert.doesNotMatch(text, /setAsDefaultProtocolClient|lsregister/, `${dir}/${name}`);
      }
    }
  });
});

describe("the package's Info.plist additions", async () => {
  const { infoPlistAdditions, urlSchemeFromEnv } = await import('../scripts/info-plist.ts');

  it('nothing by default; the URL type of open-artifacts:// (and open-artifact://, the scheme of before) only with OA_DESKTOP_URL_SCHEME=1', () => {
    assert.deepEqual(infoPlistAdditions(), {});
    assert.deepEqual(infoPlistAdditions({ urlScheme: urlSchemeFromEnv({}) }), {});
    for (const value of ['', '0', 'true', 'yes', ' 1']) assert.equal(urlSchemeFromEnv({ OA_DESKTOP_URL_SCHEME: value }), false, JSON.stringify(value));
    assert.equal(urlSchemeFromEnv({ OA_DESKTOP_URL_SCHEME: '1' }), true);
    assert.deepEqual(infoPlistAdditions({ urlScheme: true, bundleId: 'dev.openartifact.desktop' }), {
      CFBundleURLTypes: [{ CFBundleURLName: 'dev.openartifact.desktop.link', CFBundleURLSchemes: ['open-artifacts', 'open-artifact'], CFBundleTypeRole: 'Viewer' }],
    });
  });
});

describe('the app icon', () => {
  it('tells the parts of the mark apart, the front square covering the one behind', () => {
    assert.equal(markPart(15, 15), 'dot');
    assert.equal(markPart(21, 15), 'front');
    assert.equal(markPart(3, 9), 'back');
    // Inside the front square, where the back square's line would run: covered.
    assert.equal(markPart(15, 12), null);
    assert.equal(markPart(12, 12), null);
  });

  it('draws each part in its colour on the brand blue', () => {
    const size = 120;
    const file = drawIcon(size);
    // One IDAT (the PNG is ours): rows of a filter byte (0) and RGBA.
    const at = file.indexOf('IDAT');
    const rows = inflateSync(file.subarray(at + 4, at + 4 + file.readUInt32BE(at - 4)));
    const pixel = (u: number, v: number) => {
      // The mark's 24 units are 0.6 of the side, centred.
      const x = Math.floor((0.5 + (u - 12) / 40) * size);
      const y = Math.floor((0.5 + (v - 12) / 40) * size);
      const i = y * (size * 4 + 1) + 1 + x * 4;
      return '#' + [...rows.subarray(i, i + 3)].map((c) => c.toString(16).padStart(2, '0')).join('');
    };
    assert.equal(pixel(15, 15), APP_LOOK.dot);
    assert.equal(pixel(21, 15), APP_LOOK.front);
    assert.equal(pixel(3, 9), APP_LOOK.back);
    assert.notEqual(pixel(12, 12), APP_LOOK.back);
  });
});
