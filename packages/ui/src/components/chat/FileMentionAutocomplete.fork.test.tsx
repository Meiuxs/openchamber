import React, { act } from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, jest, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import { OpenCode } from '@opencode/client';

import type { ProjectFileSearchHit } from '@/lib/opencode/client';
import type { Session } from '@/lib/opencode/model';
import type { FileMentionHandle } from './FileMentionAutocomplete';

let FileMentionAutocomplete: typeof import('./FileMentionAutocomplete')['FileMentionAutocomplete'];
let I18nProvider: typeof import('@/lib/i18n')['I18nProvider'];
let SyncProvider: typeof import('@/sync/sync-context')['SyncProvider'];
let RuntimeAPIContext: typeof import('@/contexts/runtimeAPIContext')['RuntimeAPIContext'];
let apis: React.ContextType<typeof RuntimeAPIContext>;
let dom: Window;
let root: Root;
let host: HTMLDivElement;
let restore: Array<() => void>;
let searches: Array<{ query: string; type: string; resolve: (hits: ProjectFileSearchHit[]) => void }>;
let picked: string[];
let fetchMock: ReturnType<typeof spyOn<typeof globalThis, 'fetch'>>;
let rootEntries: Array<{ name: string; path: string; isDirectory: boolean }>;
const globals = new Map<string, PropertyDescriptor | undefined>();
const directory = '/mention-test';
const sdk = OpenCode.make({ baseUrl: 'http://mention.test', fetch: () => new Promise<Response>(() => undefined) });
const DEBOUNCE_MS = 180;

beforeEach(async () => {
  dom = new Window({ url: 'http://localhost' });
  const values = {
    window: dom, document: dom.document, navigator: dom.navigator,
    localStorage: dom.localStorage, sessionStorage: dom.sessionStorage,
    Node: dom.Node, Element: dom.Element, HTMLElement: dom.HTMLElement,
    HTMLInputElement: dom.HTMLInputElement, HTMLButtonElement: dom.HTMLButtonElement,
    SVGElement: dom.SVGElement, Document: dom.Document, ShadowRoot: dom.ShadowRoot,
    Event: dom.Event, MouseEvent: dom.MouseEvent, PointerEvent: dom.PointerEvent,
    KeyboardEvent: dom.KeyboardEvent, CustomEvent: dom.CustomEvent,
    MutationObserver: dom.MutationObserver, ResizeObserver: dom.ResizeObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom), IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [name, value] of Object.entries(values)) {
    globals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  fetchMock = spyOn(globalThis, 'fetch').mockImplementation(() => new Promise<Response>(() => undefined));
  ({ I18nProvider } = await import('@/lib/i18n'));
  ({ SyncProvider } = await import('@/sync/sync-context'));
  ({ RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext'));
  ({ FileMentionAutocomplete } = await import('./FileMentionAutocomplete'));
  const { createWebAPIs } = await import('../../../../web/src/api/index');
  const base = createWebAPIs();
  apis = {
    ...base,
    files: {
      ...base.files,
      listDirectory: async (path: string) => ({ directory: path, entries: rootEntries }),
    },
  };
  const { useFileSearchStore } = await import('@/stores/useFileSearchStore');
  const { useConfigStore } = await import('@/stores/useConfigStore');
  const { useDirectoryStore } = await import('@/stores/useDirectoryStore');
  const { useUIStore } = await import('@/stores/useUIStore');
  const { useGuestsStore } = await import('@/lib/guests/store');
  const priorGuests = useGuestsStore.getState();
  const priorSearch = useFileSearchStore.getState();
  const priorConfig = useConfigStore.getState();
  const priorDirectory = useDirectoryStore.getState();
  const priorUI = useUIStore.getState();
  restore = [
    () => fetchMock.mockRestore(),
    () => useFileSearchStore.setState(priorSearch),
    () => useConfigStore.setState(priorConfig),
    () => useDirectoryStore.setState(priorDirectory),
    () => useUIStore.setState(priorUI),
    () => useGuestsStore.setState(priorGuests, true),
  ];
  searches = [];
  picked = [];
  rootEntries = [
    { name: 'node_modules', path: `${directory}/node_modules`, isDirectory: true },
    { name: 'packages', path: `${directory}/packages`, isDirectory: true },
    { name: '.env', path: `${directory}/.env`, isDirectory: false },
    { name: 'README.md', path: `${directory}/README.md`, isDirectory: false },
    { name: '.git', path: `${directory}/.git`, isDirectory: true },
  ];
  useDirectoryStore.setState({ currentDirectory: directory });
  dom.localStorage.setItem('directoryTreeShowHidden', 'false');
  useUIStore.setState({ isMobile: false });
  useConfigStore.setState({ agents: [] });
  useFileSearchStore.setState({
    invalidateDirectory: () => undefined,
    searchFiles: (_directory, query, _limit, options) => new Promise<ProjectFileSearchHit[]>((resolve) => {
      searches.push({ query, type: options?.type ?? 'file', resolve });
    }),
  });
  host = document.createElement('div');
  document.body.appendChild(host);
  const { createRoot } = await import('react-dom/client');
  root = createRoot(host);
  jest.useFakeTimers();
  dom.setTimeout = globalThis.setTimeout;
  dom.clearTimeout = globalThis.clearTimeout;
});

afterEach(async () => {
  await act(async () => root.unmount());
  jest.useRealTimers();
  restore.forEach((undo) => undo());
  host.remove();
  await dom.happyDOM.close();
  for (const [name, descriptor] of globals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
  globals.clear();
});

const handle = React.createRef<FileMentionHandle>();

const renderMentions = (searchQuery: string, options: { sessions?: boolean; currentSessionId?: string | null } = {}) => act(async () => root.render(
  <SyncProvider sdk={sdk} directory="">
    <I18nProvider>
      <RuntimeAPIContext.Provider value={apis}>
        <FileMentionAutocomplete
          ref={handle}
          searchQuery={searchQuery}
          currentSessionId={options.currentSessionId ?? null}
          onClose={() => undefined}
          onSessionSelect={options.sessions ? () => undefined : undefined}
          onFileSelect={(file) => picked.push(file.relativePath ?? file.path)}
        />
      </RuntimeAPIContext.Provider>
    </I18nProvider>
  </SyncProvider>,
));

const flush = () => act(async () => undefined);

const settleDebounce = () => act(async () => {
  jest.advanceTimersByTime(DEBOUNCE_MS);
});

const hit = (relativePath: string): ProjectFileSearchHit => ({
  name: relativePath.split('/').pop() ?? relativePath,
  path: `${directory}/${relativePath}`,
  relativePath,
});

const answer = (query: string, files: string[]) => act(async () => {
  for (const search of searches) {
    if (search.query !== query) continue;
    search.resolve(search.type === 'file' ? files.map(hit) : []);
  }
});

const press = (key: string) => act(async () => handle.current?.handleKeyDown(key));

const rowPaths = () => Array.from(host.querySelectorAll('[data-mention-list] [aria-label]'))
  .map((node) => node.getAttribute('aria-label'));
const selectedRow = () => host.querySelector('.bg-interactive-selection [aria-label]')?.getAttribute('aria-label') ?? null;
const text = () => host.textContent ?? '';

test('with no query it shows the section label and the project root, directories first', async () => {
  await renderMentions('');
  await flush();

  expect(text()).toContain('Files');
  expect(text()).not.toContain('Agents');
  expect(text()).not.toContain('Sessions');
  expect(rowPaths()).toEqual(['packages', 'README.md']);
  expect(text()).not.toContain('.env');
  expect(text()).not.toContain('node_modules');
  expect(text()).not.toContain('.git');
});

test('with no query it lists the recent sessions under the session heading', async () => {
  const { useGlobalSessionsStore } = await import('@/stores/useGlobalSessionsStore');
  const prior = useGlobalSessionsStore.getState();
  // SAFETY: sessions as the global store holds them; the popup reads id, parent, title, directory and time.
  const session = (id: string, title: string, updated: number, extra: { parentID?: string } = {}) => ({
    id, title, directory, projectID: 'p', cost: 0, time: { created: 0, updated }, ...extra,
  } as Session);
  try {
    await act(async () => useGlobalSessionsStore.setState({
      hasLoaded: true,
      activeSessions: [
        session('ses_recent', 'Earlier chat', 3),
        session('ses_current', 'Current chat', 4),
        session('ses_sub', 'Subagent run', 5, { parentID: 'ses_recent' }),
        session('ses_older', 'Older chat', 1),
      ],
      archivedSessions: [],
    }));
    await renderMentions('', { sessions: true, currentSessionId: 'ses_current' });
    await flush();

    expect(text()).toContain('Sessions');
    expect(text()).toContain('Earlier chat');
    expect(text()).toContain('Older chat');
    expect(text()).not.toContain('Current chat');
    expect(text()).not.toContain('Subagent run');
  } finally {
    await act(async () => useGlobalSessionsStore.setState(prior));
  }
});

test('keyboard navigation skips the header and selects the row it highlights', async () => {
  await renderMentions('');
  await flush();

  expect(selectedRow()).toBe('packages');
  await press('ArrowDown');
  expect(selectedRow()).toBe('README.md');
  await press('Enter');
  expect(picked).toEqual(['README.md']);
});

test('a query replaces the root rows with its own answer', async () => {
  await renderMentions('');
  await flush();
  expect(text()).toContain('README.md');

  await renderMentions('zz');
  expect(text()).not.toContain('README.md');
  expect(text()).not.toContain('Files');

  await settleDebounce();
  await answer('zz', ['zz.ts']);
  expect(rowPaths()).toEqual(['zz.ts']);
  expect(text()).toContain('Files');
});

test('a query drops the highlighted root row instead of mapping it onto a search row', async () => {
  rootEntries = [
    { name: 'packages', path: `${directory}/packages`, isDirectory: true },
    { name: 'README.md', path: `${directory}/README.md`, isDirectory: false },
  ];
  const { useFilesViewTabsStore } = await import('@/stores/useFilesViewTabsStore');
  const priorTabs = useFilesViewTabsStore.getState().byRoot;
  await act(async () => useFilesViewTabsStore.setState({
    byRoot: {
      [directory]: {
        openPaths: [`${directory}/zz-b.ts`],
        selectedPath: `${directory}/zz-a.ts`,
        expandedPaths: [],
        touchedAt: 0,
      },
    },
  }));
  try {
    await renderMentions('');
    await flush();
    expect(rowPaths()).toEqual(['packages', 'zz-a.ts', 'zz-b.ts', 'README.md']);
    await press('ArrowDown');
    await press('ArrowDown');
    await press('ArrowDown');
    expect(selectedRow()).toBe('README.md');

    await renderMentions('zz');
    expect(selectedRow()).toBe('zz-a.ts');
    await press('Enter');
    expect(picked).toEqual(['zz-a.ts']);
  } finally {
    await act(async () => useFilesViewTabsStore.setState({ byRoot: priorTabs }));
  }
});

test('an empty project says to type rather than that nothing matched', async () => {
  rootEntries = [];
  await renderMentions('');
  await flush();

  expect(text()).toContain('Type to search files and agents');
  expect(text()).not.toContain('No matches found');
});
