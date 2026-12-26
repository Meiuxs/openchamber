import React, { act } from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, jest, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import { OpenCode } from '@opencode/client';

import type { ProjectFileSearchHit } from '@/lib/opencode/client';
import type { DbBindingView } from '@/lib/db-bindings/dsn';
import type { FileMentionHandle } from '../FileMentionAutocomplete';

let FileMentionAutocomplete: typeof import('../FileMentionAutocomplete')['FileMentionAutocomplete'];
let I18nProvider: typeof import('@/lib/i18n')['I18nProvider'];
let SyncProvider: typeof import('@/sync/sync-context')['SyncProvider'];
let RuntimeAPIContext: typeof import('@/contexts/runtimeAPIContext')['RuntimeAPIContext'];
let apis: React.ContextType<typeof RuntimeAPIContext>;
let useDbBindingStore: typeof import('@/stores/useDbBindingStore')['useDbBindingStore'];
let dom: Window;
let root: Root;
let host: HTMLDivElement;
let restore: Array<() => void>;
let pickedDatabases: string[];
let pickedFiles: string[];
let fetchMock: ReturnType<typeof spyOn<typeof globalThis, 'fetch'>>;
let rootEntries: Array<{ name: string; path: string; isDirectory: boolean }>;
const globals = new Map<string, PropertyDescriptor | undefined>();
const directory = '/mention-db-test';
const sdk = OpenCode.make({ baseUrl: 'http://mention-db.test', fetch: () => new Promise<Response>(() => undefined) });

const binding = (overrides: Partial<DbBindingView> = {}): DbBindingView => ({
  id: 'dbh_orders',
  alias: 'Orders',
  engine: 'postgresql',
  host: 'db.orders.local',
  port: '5432',
  database: 'orders',
  username: 'orders_user',
  sslMode: 'require',
  readonly: true,
  dbhubVersion: '2.2.0',
  maxRows: null,
  queryTimeout: 60,
  ssh: { host: 'bastion.internal', port: 22, user: 'ops', auth: 'key' },
  hasPassword: true,
  hasSshPassword: false,
  hasSshPassphrase: false,
  sharedSlug: 'team-orders',
  disabled: false,
  status: 'ready',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-03T09:30:00.000Z',
  ...overrides,
});

const setBindings = (bindings: DbBindingView[]) => {
  useDbBindingStore.setState({
    stateByDirectory: {
      [directory]: {
        bindings,
        primaryId: null,
        sharedBySlug: {},
        sharedProblems: [],
      },
    },
  });
};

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
  ({ useDbBindingStore } = await import('@/stores/useDbBindingStore'));
  ({ FileMentionAutocomplete } = await import('../FileMentionAutocomplete'));
  const { createWebAPIs } = await import('../../../../../web/src/api/index');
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
  const priorStore = useDbBindingStore.getState();
  restore = [
    () => fetchMock.mockRestore(),
    () => useDbBindingStore.setState(priorStore, true),
    () => useFileSearchStore.setState({ invalidateDirectory: () => undefined }),
    () => useConfigStore.setState({ agents: [] }),
    () => useDirectoryStore.setState({ currentDirectory: directory }),
    () => useUIStore.setState({ isMobile: false }),
    () => useGuestsStore.setState(useGuestsStore.getState(), true),
  ];
  pickedDatabases = [];
  pickedFiles = [];
  rootEntries = [];
  useDirectoryStore.setState({ currentDirectory: directory });
  useUIStore.setState({ isMobile: false });
  useConfigStore.setState({ agents: [] });
  useFileSearchStore.setState({
    invalidateDirectory: () => undefined,
    searchFiles: () => new Promise<ProjectFileSearchHit[]>(() => undefined),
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

const renderMentions = (searchQuery: string) => act(async () => root.render(
  <SyncProvider sdk={sdk} directory="">
    <I18nProvider>
      <RuntimeAPIContext.Provider value={apis}>
        <FileMentionAutocomplete
          ref={handle}
          searchQuery={searchQuery}
          onClose={() => undefined}
          onDatabaseSelect={(handleId) => pickedDatabases.push(handleId)}
          onFileSelect={(file) => pickedFiles.push(file.relativePath ?? file.path)}
        />
      </RuntimeAPIContext.Provider>
    </I18nProvider>
  </SyncProvider>,
));

const flush = () => act(async () => undefined);
const press = (key: string) => act(async () => handle.current?.handleKeyDown(key));
const text = () => host.textContent ?? '';
const rowPaths = () => Array.from(host.querySelectorAll('[data-mention-list] [aria-label]'))
  .map((node) => node.getAttribute('aria-label'));
const dbRows = () => Array.from(host.querySelectorAll('[data-db-mention-row]'))
  .map((node) => node.getAttribute('data-db-mention-row'));

test('lists current project bindings under Databases with metadata and markers', async () => {
  setBindings([
    binding(),
    binding({
      id: 'dbh_local',
      alias: 'Local SQLite',
      engine: 'sqlite',
      host: '',
      port: '',
      database: '/home/alice/private/shop.db',
      ssh: null,
      readonly: false,
      sharedSlug: null,
    }),
  ]);
  await renderMentions('');
  await flush();

  expect(text()).toContain('Databases');
  expect(dbRows()).toEqual(['dbh_orders', 'dbh_local']);
  expect(text()).toContain('Orders');
  expect(text()).toContain('postgresql');
  expect(text()).toContain('db.orders.local:5432/orders');
  expect(text()).toContain('Read-only');
  expect(text()).toContain('SSH');
  expect(text()).toContain('Shared');
  expect(text()).toContain('Local SQLite');
  expect(text()).toContain('shop.db');
  expect(text()).toContain('Read/write');
  expect(text()).not.toContain('/home/alice');
  expect(text()).not.toContain('orders_user');
  expect(text()).not.toContain('bastion.internal');
});

test('filters databases by query without case sensitivity and excludes unusable bindings', async () => {
  setBindings([
    binding({ id: 'dbh_orders', alias: 'Orders' }),
    binding({ id: 'dbh_archive', alias: 'Archive', host: 'archive.local', database: 'archive' }),
    binding({ id: 'dbh_disabled', alias: 'Disabled Archive', disabled: true }),
    binding({ id: 'dbh_missing', alias: 'Missing Archive', status: 'missingSecret' }),
  ]);
  await renderMentions('ARCHIVE');
  await flush();

  expect(text()).toContain('Databases');
  expect(dbRows()).toEqual(['dbh_archive']);
  expect(rowPaths()).toEqual(['Archive']);
  expect(text()).not.toContain('Orders');
  expect(text()).not.toContain('Disabled Archive');
  expect(text()).not.toContain('Missing Archive');
});

test('leaves the existing popup unchanged when there are no usable bindings', async () => {
  rootEntries = [{ name: 'README.md', path: `${directory}/README.md`, isDirectory: false }];
  setBindings([binding({ disabled: true })]);
  await renderMentions('');
  await flush();

  expect(text()).not.toContain('Databases');
  expect(rowPaths()).toEqual(['README.md']);
  expect(dbRows()).toEqual([]);
  await press('Enter');
  expect(pickedFiles).toEqual(['README.md']);
});

test('keeps existing groups working alongside Databases and selects with keyboard', async () => {
  rootEntries = [{ name: 'README.md', path: `${directory}/README.md`, isDirectory: false }];
  setBindings([
    binding({ id: 'dbh_orders', alias: 'Orders' }),
    binding({ id: 'dbh_sales', alias: 'Sales', database: 'sales', host: 'db.sales.local' }),
  ]);
  await renderMentions('');
  await flush();

  expect(text()).toContain('Files');
  expect(text()).toContain('Databases');
  expect(rowPaths()).toEqual(['README.md', 'Orders', 'Sales']);
  expect(dbRows()).toEqual(['dbh_orders', 'dbh_sales']);

  await press('ArrowDown');
  expect(host.querySelector('.bg-interactive-selection[aria-label]')?.getAttribute('aria-label')).toBe('Orders');
  await press('Enter');
  expect(pickedDatabases).toEqual(['dbh_orders']);

  await press('ArrowDown');
  await press('Tab');
  expect(pickedDatabases).toEqual(['dbh_orders', 'dbh_sales']);
});

test('loads project state once per popup and survives load failures', async () => {
  let ensureCalls = 0;
  useDbBindingStore.setState({
    stateByDirectory: {},
    ensureState: async () => {
      ensureCalls += 1;
      throw new Error('gateway unavailable');
    },
  });

  await renderMentions('');
  await flush();
  await act(async () => root.render(
    <SyncProvider sdk={sdk} directory="">
      <I18nProvider>
        <RuntimeAPIContext.Provider value={apis}>
          <FileMentionAutocomplete
            ref={handle}
            searchQuery="orders"
            onClose={() => undefined}
            onDatabaseSelect={(handleId) => pickedDatabases.push(handleId)}
            onFileSelect={(file) => pickedFiles.push(file.relativePath ?? file.path)}
          />
        </RuntimeAPIContext.Provider>
      </I18nProvider>
    </SyncProvider>,
  ));
  await flush();

  expect(ensureCalls).toBe(1);
  expect(text()).not.toContain('Databases');
});
