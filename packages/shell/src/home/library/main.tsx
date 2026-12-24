/**
 * Mounts the library page (page.ts says what it is): the shared `ArtifactsPage` on the daemon's Library API, its look
 * (light or dark, from the app that frames it or the system), its words (Chinese or English, from the browser), the
 * runtime's update offer (the home page's, RuntimeUpdate.tsx), and the settings view on the daemon's settings routes,
 * kept in step with the address.
 */
import '../../lib/legacy-storage.ts';
import {
  ArtifactsPage,
  createPageStore,
  EMPTY_SESSIONS,
  en,
  EnvProvider,
  injectStyles,
  PAGE_CSS,
  StoreProvider,
  translator,
  UPDATE_CSS,
  zh,
  type PageEnv,
} from '@openartifactsai/library-page';
import { withLegacyEnvelope, type HomeToHost } from '@openartifactsai/protocol';
import { StrictMode, useMemo, useRef, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { hostsForHellos } from '../../lib/host-origins.ts';
import { locale, t as homeWords, type MessageKey } from '../../lib/i18n.ts';
import {
  adoptRuntimeStatus,
  closeRuntimeUpdate,
  laterRuntimeUpdate,
  loadRuntimeStatus,
  reopenRuntimeUpdate,
  startRuntimeUpdate,
  useRuntimeUpdate,
} from '../components/RuntimeUpdate.tsx';
import { appOf, browserAddress, daemonApi, daemonChangelog, daemonSettings, libraryHost, runtimeUpdates, syncFolderHash, syncSettingsHash, type LibraryHostApp } from './page.ts';
import { TOKEN_CSS } from './tokens.ts';

const chinese = locale === 'zh-CN';
const words = chinese ? zh : en;
const t = translator((key, params) => {
  const text = (words as Record<string, string | undefined>)[key];
  return text === undefined ? key : text.replace(/\{(\w+)\}/g, (whole, name: string) => params?.[name] ?? whole);
});
document.documentElement.lang = chinese ? 'zh-CN' : 'en';

const framed = window.parent !== window;
/** The app that frames the page, and the listeners of its changes (the theme it says). */
let app: LibraryHostApp | null = null;
const appListeners = new Set<() => void>();
/** What the list depends on of the app: which artifacts it asked for, and whose sessions are its. */
const listingOf = (of: LibraryHostApp | null) => JSON.stringify([of?.harness ?? '', of?.library ?? null]);
const setApp = (next: LibraryHostApp | null) => {
  const before = listingOf(app);
  app = next;
  for (const listener of appListeners) listener();
  if (listingOf(next) !== before) void store.getState().reload();
};

let storage: Storage | null = null;
try {
  storage = typeof localStorage === 'undefined' ? null : localStorage;
} catch {
  // Storage blocked: the layout choice lasts the visit.
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.cssText = 'position:fixed;opacity:0';
    document.body.append(area);
    area.select();
    const done = document.execCommand('copy');
    area.remove();
    if (!done) throw new Error('the clipboard refused it');
  }
}

const api = daemonApi(undefined, () => app);
const settings = daemonSettings(undefined, adoptRuntimeStatus);
const store = createPageStore({
  api,
  t,
  host: libraryHost({
    app: () => app,
    framed,
    // Both envelope keys: an app on an older harness-kit reads `openArtifact`.
    toApp: (message: HomeToHost, origin: string) => window.parent.postMessage(withLegacyEnvelope(message), origin),
    navigate: (url) => location.assign(url),
    failed: (message) => store.getState().showToast(message, 'error'),
    copy: copyText,
    visible: () => document.visibilityState === 'visible',
    storage,
    untitled: (type) => {
      const name = type.replace(/\s*[(（].*[)）]\s*$/, '') || type;
      return chinese ? `未命名${name}` : `Untitled ${name}`;
    },
    typeOf: (id) => store.getState().artifacts.find((a) => a.id === id)?.typeTitle ?? '',
    // A folder's link: the daemon's own home page at that folder.
    home: `${location.origin}/`,
  }),
});

const updates = runtimeUpdates({
  get: () => useRuntimeUpdate.getState(),
  subscribe: (listener) => useRuntimeUpdate.subscribe(listener),
  start: () => void startRuntimeUpdate(),
  later: laterRuntimeUpdate,
  close: closeRuntimeUpdate,
  reopen: reopenRuntimeUpdate,
  words: (key, params) => homeWords(key as MessageKey, params),
});

// The host protocol (harness-kit's `embedLibrary`): hello to whoever frames the page; the answer counts from an origin
// a connected adapter declared, or from any while none declared one.
const helloHosts = hostsForHellos();
window.addEventListener('message', (event) => {
  if (!framed || event.source !== window.parent) return;
  const next = appOf(event.data, event.origin);
  if (!next) return;
  void helloHosts().then(({ hosts, latest }) => {
    if (!latest) return;
    if (hosts?.length && !hosts.includes(event.origin)) {
      // Taken earlier while no list could be read: it goes, and its library filter with it.
      if (app?.origin === event.origin) setApp(null);
      return;
    }
    setApp(next);
    window.parent.postMessage(withLegacyEnvelope({ openArtifacts: 'home_ready' } satisfies HomeToHost), event.origin);
  });
});
if (framed) window.parent.postMessage(withLegacyEnvelope({ openArtifacts: 'home_hello' } satisfies HomeToHost), '*');

const dark = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
function subscribeTheme(listener: () => void): () => void {
  appListeners.add(listener);
  dark?.addEventListener('change', listener);
  return () => {
    appListeners.delete(listener);
    dark?.removeEventListener('change', listener);
  };
}
const readTheme = (): 'light' | 'dark' => app?.theme ?? (dark?.matches ? 'dark' : 'light');

function Page() {
  const theme = useSyncExternalStore(subscribeTheme, readTheme, readTheme);
  const running = useRuntimeUpdate((s) => s.status?.running ?? null);
  const lastRunning = useRef<string | null>(null);
  const generation = useRef(0);
  if (running !== null && lastRunning.current !== running) {
    if (lastRunning.current !== null) generation.current += 1;
    lastRunning.current = running;
  }
  const env = useMemo<PageEnv>(() => ({ t, api, sessions: EMPTY_SESSIONS, updates, changelog: daemonChangelog(), settings }), [generation.current]);
  document.documentElement.dataset.theme = theme;
  return (
    <EnvProvider env={env}>
      <StoreProvider store={store}>
        <ArtifactsPage canCreate theme={theme} createSession={false} />
      </StoreProvider>
    </EnvProvider>
  );
}

// Before the first render: an address that names a section (`#settings/types`, `#models`) or a folder
// (`#folder/<id>`) opens on it.
syncSettingsHash(store, browserAddress(window));
syncFolderHash(store, browserAddress(window));

injectStyles('open-artifacts-library/page.css', TOKEN_CSS + PAGE_CSS + UPDATE_CSS);
void loadRuntimeStatus();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void loadRuntimeStatus();
});
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Page />
  </StrictMode>,
);
