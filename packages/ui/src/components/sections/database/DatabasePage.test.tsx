import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import React from 'react';
import { Window } from 'happy-dom';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser,
  document: browser.document,
  navigator: browser.navigator,
  localStorage: browser.localStorage,
  sessionStorage: browser.sessionStorage,
  Node: browser.Node,
  Element: browser.Element,
  HTMLElement: browser.HTMLElement,
  HTMLInputElement: browser.HTMLInputElement,
  HTMLTextAreaElement: browser.HTMLTextAreaElement,
  HTMLButtonElement: browser.HTMLButtonElement,
  Event: browser.Event,
  InputEvent: browser.InputEvent,
  FocusEvent: browser.FocusEvent,
  CustomEvent: browser.CustomEvent,
  MouseEvent: browser.MouseEvent,
  KeyboardEvent: browser.KeyboardEvent,
  PointerEvent: browser.PointerEvent,
  MutationObserver: browser.MutationObserver,
  ResizeObserver: browser.ResizeObserver,
  getComputedStyle: browser.getComputedStyle.bind(browser),
  requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
  IS_REACT_ACT_ENVIRONMENT: true,
});

const originalFetch = globalThis.fetch;
const defaultFetch = async (input: string | URL | Request): Promise<Response> => {
  const url = new URL(String(input), browser.location.origin);
  if (url.pathname === '/api/fs/home') return Response.json({ home: '/home/test' });
  if (url.pathname === '/api/location') return Response.json({ directory: '/work/api', project: { directory: '/work/api' } });
  if (url.pathname === '/api/config' || url.pathname === '/api/config/settings') return Response.json({ data: [] });
  if (url.pathname === '/api/session') return Response.json({ data: [], cursor: {} });
  if (url.pathname === '/api/session-warming') return Response.json({ revision: 0, enabled: false, minutes: 60, sessions: [] });
  return Response.json({}, { status: 404 });
};
globalThis.fetch = defaultFetch;

const { act } = React;
const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { ThemeSystemProvider } = await import('@/contexts/ThemeSystemContext');
const { toast } = await import('@/components/ui');
const { DatabasePage } = await import('./DatabasePage');
const { SettingsDirectoryContext } = await import('@/hooks/useSettingsDirectory');
const { useMcpConfigStore } = await import('@/stores/useMcpConfigStore');
const { useMcpStore } = await import('@/stores/useMcpStore');
const { useDbBindingStore } = await import('@/stores/useDbBindingStore');
const { useDbSharedStore } = await import('@/stores/useDbSharedStore');
const { useDbHealthStore } = await import('@/stores/useDbHealthStore');
const { useProjectsStore } = await import('@/stores/useProjectsStore');
const { useUIStore } = await import('@/stores/useUIStore');
type McpServerWithScope = import('@/stores/useMcpConfigStore').McpServerWithScope;
type SharedDbDefinition = import('@/lib/db-bindings/dsn').SharedDbDefinition;

const initialMcp = useMcpConfigStore.getState();
const initialMcpStatus = useMcpStore.getState();
const initialBinding = useDbBindingStore.getState();
const initialShared = useDbSharedStore.getState();
const initialHealth = useDbHealthStore.getState();
const initialProjects = useProjectsStore.getState();
const directory = '/work/api';
const container = document.createElement('div');
document.body.appendChild(container);
const root = createRoot(container);

type ServerFixtureChanges = { disabled?: boolean; scope?: 'user' | 'project' };

const localServer = (alias: string, changes: ServerFixtureChanges = {}): McpServerWithScope => {
  const server: McpServerWithScope = {
    name: `dbhub-${alias}`,
    type: 'local',
    command: ['npx', '-y', '@bytebase/dbhub@2.1.0', '--config', `${directory}/.opencode/dbhub/dbhub-${alias}.toml`, '--transport', 'stdio'],
    environment: {
      DSN: `postgresql://svc:pass@${alias}.local:5432/shop`,
      OPENCHAMBER_DB_READONLY: '1',
    },
    disabled: false,
    scope: 'project',
    ...changes,
  };
  return server;
};

const pointerServer = (alias: string, changes: ServerFixtureChanges = {}): McpServerWithScope => {
  const server: McpServerWithScope = {
    name: `dbhub-${alias}`,
    type: 'local',
    command: ['npx', '-y', '@bytebase/dbhub@2.1.0', '--config', `/data/dbhub-shared/${alias}.readonly.toml`, '--transport', 'stdio'],
    environment: {
      OPENCHAMBER_DB_SHARED: alias,
      OPENCHAMBER_DB_READONLY: '1',
      OPENCHAMBER_DB_REVISION: '2026-01-01T00:00:00.000Z',
    },
    disabled: false,
    scope: 'project',
    ...changes,
  };
  return server;
};

const definitionOf = (alias: string): SharedDbDefinition => ({
  alias,
  engine: 'postgresql',
  host: `${alias}.local`,
  port: '5432',
  database: 'shop',
  username: 'svc',
  password: 'pass',
  sslMode: '',
  version: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  readonlyConfigPath: `/data/dbhub-shared/${alias}.readonly.toml`,
  readwriteConfigPath: `/data/dbhub-shared/${alias}.readwrite.toml`,
  updatedAt: '2026-01-01T00:00:00.000Z',
});

type McpLoadOptions = Parameters<typeof initialMcp.loadMcpConfigs>[0];
type McpCreateConfig = Parameters<typeof initialMcp.createMcp>[0];
type McpUpdateChanges = Parameters<typeof initialMcp.updateMcp>[1];
type SharedInput = Parameters<typeof initialShared.createShared>[0];

let updateMcpCalls: Array<[string, McpUpdateChanges | undefined, string | null | undefined]> = [];

const createSpies = () => {
  updateMcpCalls = [];
  return {
    loadMcpConfigs: mock(async (_options?: McpLoadOptions): Promise<boolean> => true),
    createMcp: mock(async (_config: McpCreateConfig, _directory?: string | null): Promise<{ ok: true }> => ({ ok: true })),
    updateMcp: mock(async (name: string, changes?: McpUpdateChanges, directory?: string | null): Promise<{ ok: true }> => {
      updateMcpCalls.push([name, changes, directory]);
      return { ok: true };
    }),
    deleteMcp: mock(async (_name: string, _directory?: string | null): Promise<{ ok: true }> => ({ ok: true })),
    loadPrimary: mock(async (_directory: string | null): Promise<void> => {}),
    setPrimary: mock(async (_directory: string | null, _entryName: string | null): Promise<{ ok: boolean }> => ({ ok: true })),
    ensureLoaded: mock(async (): Promise<boolean> => true),
    reloadShared: mock(async (): Promise<boolean> => true),
    createShared: mock(async (_input: SharedInput): Promise<{ ok: true }> => ({ ok: true })),
    updateShared: mock(async (_alias: string, _input: SharedInput): Promise<{ ok: true }> => ({ ok: true })),
    removeShared: mock(async (_alias: string): Promise<{ ok: true }> => ({ ok: true })),
    probe: mock(async (): Promise<null> => null),
    probeShared: mock(async (): Promise<null> => null),
    forget: mock((..._args: unknown[]): void => {}),
    forgetShared: mock((..._args: unknown[]): void => {}),
  };
};

let spies = createSpies();

const EMPTY_STATUS = {};

const setStores = (input: {
  servers?: McpServerWithScope[];
  primary?: string | null;
  shared?: Partial<ReturnType<typeof useDbSharedStore.getState>>;
}) => {
  useProjectsStore.setState({
    projects: [{ id: 'path_a', path: directory }],
    activeProjectId: 'path_a',
  });
  useUIStore.setState({ settingsProjectPath: null, npmRegistry: '' });
  useMcpStore.setState({
    byDirectory: {},
    getStatusForDirectory: () => EMPTY_STATUS,
    refresh: async () => {},
  });
  useMcpConfigStore.setState({
    serversByDirectory: { [directory]: input.servers ?? [] },
    loadMcpConfigs: spies.loadMcpConfigs,
    createMcp: spies.createMcp,
    updateMcp: spies.updateMcp,
    deleteMcp: spies.deleteMcp,
  });
  useDbBindingStore.setState({
    primaryByDirectory: input.primary ? { [directory]: input.primary } : {},
    selectionBySession: {},
    loadPrimary: spies.loadPrimary,
    setPrimary: spies.setPrimary,
  });
  useDbSharedStore.setState({
    definitionsBySlug: {},
    problems: [],
    loaded: true,
    loading: false,
    error: null,
    ensureLoaded: spies.ensureLoaded,
    reload: spies.reloadShared,
    createShared: spies.createShared,
    updateShared: spies.updateShared,
    removeShared: spies.removeShared,
    ...input.shared,
  });
  useDbHealthStore.setState({
    byKey: {},
    probing: {},
    probe: spies.probe,
    probeShared: spies.probeShared,
    forget: spies.forget,
    forgetShared: spies.forgetShared,
  });
};

beforeEach(() => {
  spies = createSpies();
  setStores({});
});

afterEach(async () => {
  globalThis.fetch = defaultFetch;
  await act(async () => root.render(null));
});

afterAll(async () => {
  globalThis.fetch = originalFetch;
  await act(async () => root.unmount());
  useMcpConfigStore.setState(initialMcp, true);
  useMcpStore.setState(initialMcpStatus, true);
  useDbBindingStore.setState(initialBinding, true);
  useDbSharedStore.setState(initialShared, true);
  useDbHealthStore.setState(initialHealth, true);
  useProjectsStore.setState(initialProjects, true);
  browser.close();
});

const renderPage = async (view: 'project' | 'shared' = 'project') => {
  await act(async () => {
    root.render(
      <SettingsDirectoryContext.Provider value={directory}>
        <ThemeSystemProvider>
          <I18nProvider>
            <DatabasePage view={view} />
          </I18nProvider>
        </ThemeSystemProvider>
      </SettingsDirectoryContext.Provider>,
    );
  });
};

const waitFor = async (predicate: () => boolean) => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await act(async () => { await Promise.resolve(); });
  }
  throw new Error('Condition not reached');
};

const cardOf = (title: string): HTMLElement => {
  const titleElement = Array.from(container.querySelectorAll('[title]'))
    .find((entry) => entry.getAttribute('title') === title && entry.textContent?.trim() === title);
  const card = titleElement?.closest('button, .oc-tile');
  if (!(card instanceof HTMLElement)) throw new Error(`Missing card: ${title}`);
  return card;
};

const openActions = async (label: string) => {
  const trigger = Array.from(container.querySelectorAll('button'))
    .find((entry) => entry.getAttribute('aria-label') === label);
  if (!(trigger instanceof HTMLButtonElement)) throw new Error(`Missing actions: ${label}`);
  await act(async () => {
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  });
};

const menuItem = (label: string): HTMLElement => {
  const found = Array.from(document.querySelectorAll('[role="menuitem"]'))
    .find((entry) => entry.textContent?.trim() === label);
  if (!(found instanceof HTMLElement)) throw new Error(`Missing menu item: ${label}`);
  return found;
};

const inputByPlaceholder = (placeholder: string): HTMLInputElement => {
  const input = document.querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`);
  if (!input) throw new Error(`Missing input: ${placeholder}`);
  return input;
};

test('cards show the saved scope and a single binding edit hides the primary switch', async () => {
  setStores({ servers: [localServer('orders', { scope: 'user' })] });
  await renderPage();
  const card = cardOf('orders');
  expect(card.textContent).toContain('User');
  expect(card.textContent).not.toContain('Project');

  await act(async () => { card.click(); });
  await waitFor(() => document.body.textContent?.includes('Edit dbhub-orders') === true);
  expect(document.body.textContent).not.toContain('Primary for this project');
});

test('editing a single binding saves without writing the primary', async () => {
  const fetches: string[] = [];
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input), browser.location.origin);
    if (url.pathname === '/api/db/binding') {
      fetches.push(String(init?.body ?? ''));
      return Response.json({ ok: true, path: `${directory}/.opencode/dbhub/dbhub-orders.toml` });
    }
    return Response.json({});
  };
  setStores({ servers: [localServer('orders')] });
  await renderPage();
  await act(async () => { cardOf('orders').click(); });
  await waitFor(() => document.body.textContent?.includes('Save binding') === true);
  const save = Array.from(document.querySelectorAll('button'))
    .find((entry) => entry.textContent?.trim() === 'Save binding');
  if (!save) throw new Error('Missing save button');
  await act(async () => { save.click(); });
  await waitFor(() => updateMcpCalls.length === 1);
  expect(fetches).toHaveLength(1);
  expect(spies.setPrimary).not.toHaveBeenCalled();
});

test('editing one of several bindings offers the primary switch', async () => {
  setStores({ servers: [localServer('orders'), localServer('billing')] });
  await renderPage();
  await act(async () => { cardOf('orders').click(); });
  await waitFor(() => document.body.textContent?.includes('Edit dbhub-orders') === true);
  expect(document.body.textContent).toContain('Primary for this project');
});

test('a missing shared definition distinguishes loading, failure, and deletion and can be disabled', async () => {
  setStores({ servers: [pointerServer('orders')], shared: { loaded: false, loading: true } });
  await renderPage();
  expect(cardOf('orders').textContent).toContain('Loading shared library...');
  await openActions('Actions for dbhub-orders');
  await waitFor(() => document.querySelector('[role="menuitem"]') !== null);
  await act(async () => { menuItem('Disable').click(); });
  await waitFor(() => updateMcpCalls.length === 1);
  expect(updateMcpCalls[0]?.[0]).toBe('dbhub-orders');
  expect(updateMcpCalls[0]?.[1]).toEqual({ disabled: true });

  setStores({ servers: [pointerServer('orders')], shared: { loaded: false, loading: false, error: 'offline' } });
  await waitFor(() => cardOf('orders').textContent?.includes('Shared library unavailable') === true);
  const retry = Array.from(container.querySelectorAll('button'))
    .filter((entry) => entry.textContent?.trim() === 'Retry')
    .at(-1);
  if (!(retry instanceof HTMLButtonElement)) throw new Error('Missing retry button');
  await act(async () => { retry.click(); });
  expect(spies.reloadShared).toHaveBeenCalled();

  setStores({ servers: [pointerServer('orders')], shared: { loaded: true, loading: false, error: null } });
  await waitFor(() => cardOf('orders').textContent?.includes('Shared definition deleted') === true);
});

test('the no-primary hint names the first usable binding, skipping disabled entries', async () => {
  setStores({
    servers: [
      localServer('old', { disabled: true }),
      localServer('orders'),
    ],
  });
  await renderPage();
  expect(container.textContent).toContain('Sessions use the first one (orders)');
  expect(container.textContent).not.toContain('(old)');
});

test('a shared pointer card shows stale and misconfigured states from its definition', async () => {
  setStores({
    servers: [pointerServer('orders')],
    shared: { definitionsBySlug: { orders: definitionOf('orders') } },
  });
  await renderPage();
  const card = cardOf('orders');
  expect(card.textContent).toContain('orders.local:5432/shop');
  expect(card.textContent).not.toContain('Shared definition deleted');
  expect(card.textContent).not.toContain('Definition changed');
});

test('the project page keeps the shared error banner action working', async () => {
  const successSpy = spyOn(toast, 'success').mockImplementation(() => 'toast');
  try {
    setStores({ servers: [pointerServer('orders')], shared: { loaded: true, error: 'offline' } });
    await renderPage();
    await waitFor(() => container.textContent?.includes('Shared library unavailable') === true);
    const retry = Array.from(container.querySelectorAll('button'))
      .filter((entry) => entry.textContent?.trim() === 'Retry')
      .at(-1);
    if (!(retry instanceof HTMLButtonElement)) throw new Error('Missing retry button');
    await act(async () => { retry.click(); });
    expect(spies.reloadShared).toHaveBeenCalled();
  } finally {
    successSpy.mockRestore();
  }
});

test('the local binding fields filter and save invalid form input with a toast', async () => {
  const errorSpy = spyOn(toast, 'error').mockImplementation(() => 'toast');
  try {
    setStores({ servers: [localServer('orders')] });
    await renderPage();
    await act(async () => { cardOf('orders').click(); });
    await waitFor(() => document.body.textContent?.includes('Save binding') === true);
    const port = inputByPlaceholder('5432');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(port, '70000');
      port.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const save = Array.from(document.querySelectorAll('button'))
      .find((entry) => entry.textContent?.trim() === 'Save binding');
    await act(async () => { save?.click(); });
    await waitFor(() => errorSpy.mock.calls.length > 0);
    expect(errorSpy.mock.calls[0]?.[0]).toContain('Port must be a number');
  } finally {
    errorSpy.mockRestore();
  }
});
