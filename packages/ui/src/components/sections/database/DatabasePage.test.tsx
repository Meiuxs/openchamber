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
const { useDbBindingStore } = await import('@/stores/useDbBindingStore');
const { useDbSharedStore } = await import('@/stores/useDbSharedStore');
const { useDbHealthStore } = await import('@/stores/useDbHealthStore');
const { useProjectsStore } = await import('@/stores/useProjectsStore');
const { useUIStore } = await import('@/stores/useUIStore');
const { healthKeyOf } = await import('@/lib/db-bindings/health');
type DbBindingView = import('@/lib/db-bindings/dsn').DbBindingView;
type DbSharedView = import('@/lib/db-bindings/dsn').DbSharedView;
type DbDirectoryState = import('@/lib/db-bindings/api').DbDirectoryState;

const initialBinding = useDbBindingStore.getState();
const initialShared = useDbSharedStore.getState();
const initialHealth = useDbHealthStore.getState();
const initialProjects = useProjectsStore.getState();
const directory = '/work/api';
const container = document.createElement('div');
document.body.appendChild(container);
const root = createRoot(container);

const binding = (alias: string, overrides: Partial<DbBindingView> = {}): DbBindingView => ({
  id: `bnd_${alias}`,
  alias,
  engine: 'postgresql',
  host: `${alias}.local`,
  port: '5432',
  database: 'shop',
  username: 'svc',
  sslMode: '',
  readonly: true,
  dbhubVersion: '2.2.0',
  maxRows: null,
  queryTimeout: 60,
  ssh: null,
  hasPassword: true,
  hasSshPassword: false,
  hasSshPassphrase: false,
  sharedSlug: null,
  disabled: false,
  status: 'ready',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

const sharedView = (slug: string, overrides: Partial<DbSharedView> = {}): DbSharedView => ({
  slug,
  alias: slug,
  engine: 'postgresql',
  host: `${slug}.local`,
  port: '5432',
  database: 'shop',
  username: 'svc',
  sslMode: '',
  readonly: true,
  maxRows: null,
  queryTimeout: 60,
  ssh: null,
  hasPassword: true,
  hasSshPassword: false,
  hasSshPassphrase: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

const sharedBinding = (slug: string, overrides: Partial<DbBindingView> = {}): DbBindingView => ({
  ...binding(slug, { sharedSlug: slug }),
  ...overrides,
});

type BindingLoad = Parameters<typeof initialBinding.loadState>[0];
type BindingPrimary = Parameters<typeof initialBinding.setPrimary>[1];

let probeCalls: Array<{ bindingId: string; force: boolean }> = [];
let loadStateCalls: number = 0;
let loadStateDirectories: string[] = [];
let reloadSharedCalls: number = 0;

const createSpies = () => {
  probeCalls = [];
  loadStateCalls = 0;
  loadStateDirectories = [];
  reloadSharedCalls = 0;
  return {
    loadState: mock(async (targetDirectory: BindingLoad): Promise<boolean> => {
      loadStateCalls += 1;
      if (targetDirectory) loadStateDirectories.push(targetDirectory);
      return true;
    }),
    setPrimary: mock(async (_directory: BindingLoad, _bindingId: BindingPrimary): Promise<{ ok: boolean }> => ({ ok: true })),
    ensureShared: mock(async (): Promise<boolean> => true),
    reloadShared: mock(async (): Promise<boolean> => {
      reloadSharedCalls += 1;
      return true;
    }),
    probe: mock(async (input: { bindingId: string; force?: boolean }) => {
      probeCalls.push({ bindingId: input.bindingId, force: input.force === true });
      return { ok: true, at: 1, source: 'probe' as const };
    }),
    probeShared: mock(async (): Promise<null> => null),
    forget: mock((..._args: unknown[]): void => {}),
    forgetShared: mock((..._args: unknown[]): void => {}),
  };
};

let spies = createSpies();

const setStores = (input: {
  bindings?: DbBindingView[];
  primaryId?: string | null;
  sharedBySlug?: Record<string, DbSharedView>;
  gateway?: { available: boolean; reason?: string };
  shared?: Partial<ReturnType<typeof useDbSharedStore.getState>>;
  healthByKey?: Record<string, unknown>;
  migrationProblems?: string[];
  sharedProblems?: string[];
}) => {
  useProjectsStore.setState({
    projects: [{ id: 'path_a', path: directory }],
    activeProjectId: 'path_a',
  });
  useUIStore.setState({ settingsProjectPath: null, npmRegistry: '' });
  const directoryState: DbDirectoryState = {
    bindings: input.bindings ?? [],
    primaryId: input.primaryId ?? null,
    sharedBySlug: input.sharedBySlug ?? {},
    sharedProblems: input.sharedProblems ?? [],
    migrationProblems: input.migrationProblems ?? [],
  };
  if (input.gateway) directoryState.gateway = input.gateway;
  useDbBindingStore.setState({
    stateByDirectory: { [directory]: directoryState },
    primaryByDirectory: {},
    selectionBySession: {},
    loadState: spies.loadState,
    setPrimary: spies.setPrimary,
  });
  useDbSharedStore.setState({
    definitionsBySlug: {},
    problems: [],
    loaded: true,
    loading: false,
    error: null,
    ensureLoaded: spies.ensureShared,
    reload: spies.reloadShared,
    ...input.shared,
  });
  useDbHealthStore.setState({
    byKey: (input.healthByKey ?? {}) as never,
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
  useDbBindingStore.setState(initialBinding, true);
  useDbSharedStore.setState(initialShared, true);
  useDbHealthStore.setState(initialHealth, true);
  useProjectsStore.setState(initialProjects, true);
  browser.close();
});

const renderPage = async (view: 'project' | 'shared' = 'project', settingsDirectory: string | null = directory) => {
  await act(async () => {
    root.render(
      <SettingsDirectoryContext.Provider value={settingsDirectory}>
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

test('cards show source handle, engine, endpoint, mode and the primary badge', async () => {
  setStores({
    bindings: [
      binding('orders', { ssh: { host: 'jump.local', port: 22, user: 'ops', auth: 'key' } }),
      binding('billing', { readonly: false }),
    ],
    primaryId: 'bnd_orders',
  });
  await renderPage();
  const orders = cardOf('orders');
  expect(orders.textContent).toContain('bnd_orders');
  expect(orders.textContent).toContain('PostgreSQL');
  expect(orders.textContent).toContain('orders.local:5432/shop');
  expect(orders.textContent).toContain('Read-only');
  expect(orders.textContent).toContain('SSH');
  expect(orders.textContent).toContain('Primary');
  expect(cardOf('billing').textContent).toContain('Read/write');
});

test('cards show status pills for bindings that are not usable', async () => {
  setStores({
    bindings: [
      binding('secret', { status: 'missingSecret' }),
      sharedBinding('gone', { status: 'definitionMissing', host: '', port: '', database: '', engine: 'mysql' }),
      sharedBinding('scope', { status: 'outOfScope' }),
      binding('remote', { status: 'unsupportedRuntime' }),
    ],
  });
  await renderPage();
  expect(cardOf('secret').textContent).toContain('Credential missing');
  expect(cardOf('gone').textContent).toContain('Shared definition deleted');
  expect(cardOf('scope').textContent).toContain('Out of scope');
  expect(cardOf('remote').textContent).toContain('Unsupported runtime');
});

test('editing a single binding saves without writing the primary', async () => {
  const fetches: Array<{ url: string; method: string; body: string }> = [];
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input), browser.location.origin);
    fetches.push({ url: url.pathname, method: init?.method ?? 'GET', body: String(init?.body ?? '') });
    if (url.pathname === `/api/db/v2/bindings/bnd_orders`) {
      return Response.json({ ok: true, binding: binding('orders') });
    }
    if (url.pathname === '/api/db/v2/state') {
      return Response.json({ ok: true, bindings: [binding('orders')], primaryId: null, sharedBySlug: {}, sharedProblems: [] });
    }
    return Response.json({});
  };
  const successSpy = spyOn(toast, 'success').mockImplementation(() => 'toast');
  try {
    setStores({ bindings: [binding('orders')] });
    await renderPage();
    await act(async () => { cardOf('orders').click(); });
    await waitFor(() => document.body.textContent?.includes('Edit orders') === true);
    expect(document.body.textContent).not.toContain('Primary for this project');
    const save = Array.from(document.querySelectorAll('button'))
      .find((entry) => entry.textContent?.trim() === 'Save binding');
    if (!save) throw new Error('Missing save button');
    await act(async () => { save.click(); });
    await waitFor(() => fetches.some((entry) => entry.method === 'PUT' && entry.url.startsWith('/api/db/v2/bindings/')));
    expect(fetches.find((entry) => entry.method === 'PUT' && entry.url.startsWith('/api/db/v2/bindings/'))?.url).toBe('/api/db/v2/bindings/bnd_orders');
    await waitFor(() => document.body.textContent?.includes('Edit orders') === false);
    expect(spies.setPrimary).not.toHaveBeenCalled();
    expect(successSpy).toHaveBeenCalled();
  } finally {
    successSpy.mockRestore();
  }
});

test('editing one of several bindings offers the primary switch', async () => {
  setStores({ bindings: [binding('orders'), binding('billing')], primaryId: 'bnd_orders' });
  await renderPage();
  await act(async () => { cardOf('orders').click(); });
  await waitFor(() => document.body.textContent?.includes('Edit orders') === true);
  expect(document.body.textContent).toContain('Primary for this project');
});

test('deleting a binding asks for confirmation and calls the v2 delete route', async () => {
  const deletes: Array<{ url: string; method: string; directory: string | null }> = [];
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input), browser.location.origin);
    if (url.pathname.startsWith('/api/db/v2/bindings/')) {
      const headers = new Headers(init?.headers);
      deletes.push({ url: url.pathname, method: init?.method ?? 'GET', directory: headers.get('x-opencode-directory') });
      return Response.json({ ok: true, removed: true });
    }
    return Response.json({});
  };
  const successSpy = spyOn(toast, 'success').mockImplementation(() => 'toast');
  try {
    setStores({ bindings: [binding('orders')] });
    await renderPage();
    await openActions('Actions for orders');
    await waitFor(() => document.querySelector('[role="menuitem"]') !== null);
    await act(async () => { menuItem('Delete').click(); });
    await waitFor(() => document.body.textContent?.includes('Remove orders?') === true);
    const confirm = Array.from(document.querySelectorAll('button'))
      .filter((entry) => entry.textContent?.trim() === 'Delete')
      .at(-1);
    if (!(confirm instanceof HTMLButtonElement)) throw new Error('Missing delete confirmation');
    await act(async () => { confirm.click(); });
    await waitFor(() => deletes.length === 1);
    expect(deletes[0]).toEqual({ url: '/api/db/v2/bindings/bnd_orders', method: 'DELETE', directory });
    expect(loadStateCalls).toBeGreaterThanOrEqual(2);
    await waitFor(() => document.body.textContent?.includes('Remove orders?') === false);
  } finally {
    successSpy.mockRestore();
  }
});

test('a shared binding without a definition shows a missing-definition pill and can be removed', async () => {
  const deletes: Array<string> = [];
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input), browser.location.origin);
    if (url.pathname.startsWith('/api/db/v2/bindings/') && init?.method === 'DELETE') {
      deletes.push(url.pathname);
      return Response.json({ ok: true, removed: true });
    }
    return Response.json({});
  };
  const successSpy = spyOn(toast, 'success').mockImplementation(() => 'toast');
  try {
    setStores({
      bindings: [sharedBinding('orders', {
        status: 'definitionMissing',
        engine: 'mysql',
        host: '',
        port: '',
        database: '',
      })],
    });
    await renderPage();
    const card = cardOf('orders');
    expect(card.textContent).toContain('Shared definition deleted');
    await openActions('Actions for orders');
    await waitFor(() => document.querySelector('[role="menuitem"]') !== null);
    expect(Array.from(document.querySelectorAll('[role="menuitem"]')).some((entry) => entry.textContent?.trim() === 'Disable')).toBe(false);
    await act(async () => { menuItem('Remove from project').click(); });
    await waitFor(() => deletes.length === 1);
    expect(deletes[0]).toBe('/api/db/v2/bindings/bnd_orders');
  } finally {
    successSpy.mockRestore();
  }
});

test('switching a shared binding mode updates readonly through the v2 binding route', async () => {
  const puts: Array<{ url: string; body: unknown }> = [];
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input), browser.location.origin);
    if (url.pathname.startsWith('/api/db/v2/bindings/') && init?.method === 'PUT') {
      puts.push({ url: url.pathname, body: JSON.parse(String(init.body)) });
      return Response.json({ ok: true, binding: sharedBinding('orders', { readonly: false }) });
    }
    return Response.json({});
  };
  const successSpy = spyOn(toast, 'success').mockImplementation(() => 'toast');
  try {
    setStores({ bindings: [sharedBinding('orders')], sharedBySlug: { orders: sharedView('orders') } });
    await renderPage();
    await openActions('Actions for orders');
    await waitFor(() => document.querySelector('[role="menuitem"]') !== null);
    await act(async () => { menuItem('Switch to read/write').click(); });
    await waitFor(() => document.body.textContent?.includes('Enable read-write access?') === true);
    expect(puts.length).toBe(0);
    const confirm = Array.from(document.querySelectorAll('button'))
      .find((entry) => entry.textContent?.trim() === 'Enable read-write');
    if (!(confirm instanceof HTMLButtonElement)) throw new Error('Missing read-write confirmation');
    await act(async () => { confirm.click(); });
    await waitFor(() => puts.length === 1);
    expect(puts[0]?.url).toBe('/api/db/v2/bindings/bnd_orders');
    expect(puts[0]?.body).toEqual({ readonly: false, dbhubVersion: '2.2.0' });
  } finally {
    successSpy.mockRestore();
  }
});

test('the no-primary hint names the first usable binding, skipping disabled entries', async () => {
  setStores({
    bindings: [
      binding('old', { disabled: true }),
      binding('orders'),
    ],
  });
  await renderPage();
  expect(container.textContent).toContain('Sessions use the first one (orders)');
  expect(container.textContent).not.toContain('(old)');
});

test('the shared library error banner retries and the missing definition stays visible', async () => {
  setStores({
    bindings: [sharedBinding('orders', { status: 'definitionMissing', engine: 'mysql', host: '', port: '', database: '' })],
    shared: { loaded: false, loading: false, error: 'offline' },
  });
  await renderPage();
  expect(cardOf('orders').textContent).toContain('Shared definition deleted');
  await waitFor(() => container.textContent?.includes('Shared library unavailable') === true);
  const sharedError = Array.from(container.querySelectorAll('p'))
    .find((entry) => entry.textContent?.trim() === 'Shared library unavailable');
  const retry = sharedError?.parentElement?.querySelector('button');
  if (!(retry instanceof HTMLButtonElement)) throw new Error('Missing retry button');
  await act(async () => { retry.click(); });
  await waitFor(() => reloadSharedCalls === 1);
});

test('test all probes every enabled binding with force and skips disabled ones', async () => {
  setStores({
    bindings: [binding('orders'), binding('old', { disabled: true }), binding('billing')],
  });
  await renderPage();
  await waitFor(() => probeCalls.length === 2);
  probeCalls = [];
  const testAll = container.querySelector('button[aria-label="Test all databases"]');
  if (!(testAll instanceof HTMLButtonElement)) throw new Error('Missing test all button');
  await act(async () => { testAll.click(); });
  await waitFor(() => probeCalls.length === 2);
  expect(probeCalls.map((call) => call.bindingId).sort()).toEqual(['bnd_billing', 'bnd_orders']);
  expect(probeCalls.every((call) => call.force)).toBe(true);
});

test('the local binding fields filter and save invalid form input with a toast', async () => {
  const errorSpy = spyOn(toast, 'error').mockImplementation(() => 'toast');
  try {
    setStores({ bindings: [binding('orders')] });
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

test('search filters bindings and the sort toggle reorders them', async () => {
  setStores({
    bindings: [
      binding('orders', { updatedAt: '2026-01-01T00:00:00.000Z' }),
      binding('billing', { updatedAt: '2026-02-01T00:00:00.000Z' }),
    ],
  });
  await renderPage();
  const search = container.querySelector<HTMLInputElement>('input[placeholder="Search databases"]');
  if (!search) throw new Error('Missing database search input');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    setter?.call(search, 'bill');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(container.textContent).toContain('billing');
  expect(container.textContent).not.toContain('orders.local');

  await act(async () => {
    setter?.call(search, '');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const sort = container.querySelector<HTMLButtonElement>('button[aria-label="Sort databases"]');
  if (!sort) throw new Error('Missing sort button');
  await act(async () => { sort.click(); });
  expect(sort.textContent).toContain('Recently updated');
  const titleOrder = Array.from(container.querySelectorAll('[title]'))
    .filter((entry) => ['orders', 'billing'].includes(entry.getAttribute('title') ?? ''))
    .map((entry) => entry.getAttribute('title'));
  expect(titleOrder.slice(0, 2)).toEqual(['billing', 'orders']);
});

test('an unavailable gateway banner keeps bindings visible but omits session actions', async () => {
  setStores({
    bindings: [binding('orders'), binding('billing')],
    gateway: { available: false, reason: 'external OpenCode' },
  });
  await renderPage();
  expect(container.textContent).toContain('dbhub gateway tools are unavailable in this runtime');
  expect(container.textContent).toContain('external OpenCode');
  expect(cardOf('orders').textContent).toContain('bnd_orders');
  await openActions('Actions for orders');
  await waitFor(() => document.querySelector('[role="menuitem"]') !== null);
  const labels = Array.from(document.querySelectorAll('[role="menuitem"]'))
    .map((entry) => entry.textContent?.trim());
  expect(labels).not.toContain('Copy source handle');
  expect(labels).not.toContain('Set as primary');
  expect(labels).toContain('Copy to project');
});

test('copying a binding to another local project posts the target and reloads it', async () => {
  const copies: Array<{ body: unknown; directory: string | null }> = [];
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input), browser.location.origin);
    if (url.pathname === '/api/db/v2/transfer/copy' && init?.method === 'POST') {
      const headers = new Headers(init.headers);
      copies.push({ body: JSON.parse(String(init.body)), directory: headers.get('x-opencode-directory') });
      return Response.json({ ok: true, binding: binding('orders', { id: 'bnd_target' }) });
    }
    return Response.json({});
  };
  const successSpy = spyOn(toast, 'success').mockImplementation(() => 'toast');
  try {
    setStores({ bindings: [binding('orders')] });
    useProjectsStore.setState({
      projects: [
        { id: 'path_a', path: directory },
        { id: 'path_b', path: '/work/other' },
      ],
      activeProjectId: 'path_a',
    });
    await renderPage();
    await openActions('Actions for orders');
    await waitFor(() => document.querySelector('[role="menuitem"]') !== null);
    await act(async () => { menuItem('Copy to project').click(); });
    await waitFor(() => document.body.textContent?.includes('Copy orders to another project') === true);
    const confirm = Array.from(document.querySelectorAll('button'))
      .find((entry) => entry.textContent?.trim() === 'Copy binding');
    if (!(confirm instanceof HTMLButtonElement)) throw new Error('Missing copy confirmation');
    await act(async () => { confirm.click(); });
    await waitFor(() => copies.length === 1);
    expect(copies[0]).toEqual({
      body: {
        fromDirectory: directory,
        bindingId: 'bnd_orders',
        toDirectory: '/work/other',
        newAlias: 'orders',
      },
      directory,
    });
    await waitFor(() => loadStateDirectories.includes('/work/other'));
    expect(successSpy).toHaveBeenCalled();
  } finally {
    successSpy.mockRestore();
  }
});

test('a failed initial load shows an error with retry instead of an empty state', async () => {
  let ok = false;
  let attempts = 0;
  const loadState = mock(async (targetDirectory: BindingLoad): Promise<boolean> => {
    attempts += 1;
    if (!ok) return false;
    useDbBindingStore.setState({
      stateByDirectory: {
        [directory]: {
          bindings: [binding('orders')],
          primaryId: null,
          sharedBySlug: {},
          sharedProblems: [],
          migrationProblems: [],
        },
      },
    });
    return Boolean(targetDirectory);
  });
  setStores({});
  useDbBindingStore.setState({ stateByDirectory: {}, loadState });

  await renderPage();
  await waitFor(() => container.textContent?.includes('Could not load project databases.') === true);
  expect(container.textContent).not.toContain('No database bindings yet');
  expect(container.textContent).not.toContain('Bind database');
  expect(attempts).toBe(1);

  ok = true;
  const retry = Array.from(container.querySelectorAll('button'))
    .find((entry) => entry.textContent?.trim() === 'Retry');
  if (!(retry instanceof HTMLButtonElement)) throw new Error('Missing load retry');
  await act(async () => { retry.click(); });
  await waitFor(() => cardOf('orders').textContent.includes('bnd_orders'));
  expect(attempts).toBeGreaterThanOrEqual(2);
});

test('without a selected project the page asks for one instead of offering creation', async () => {
  setStores({});
  await renderPage('project', null);
  expect(container.textContent).toContain('Select a project to view and manage its database bindings.');
  expect(container.textContent).not.toContain('Bind database');
  expect(container.textContent).not.toContain('No database bindings yet');
});

test('searching hides the add card and probing bindings show a checking pill', async () => {
  setStores({ bindings: [binding('orders'), binding('billing')] });
  useDbHealthStore.setState({ probing: { [healthKeyOf(directory, 'bnd_orders')]: true } });
  await renderPage();
  expect(cardOf('orders').textContent).toContain('Checking...');
  expect(container.textContent).toContain('Bind database');

  const search = container.querySelector<HTMLInputElement>('input[placeholder="Search databases"]');
  if (!search) throw new Error('Missing database search input');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    setter?.call(search, 'bill');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(container.textContent).not.toContain('Bind database');
});

test('enabling a shared definition posts sharedSlug to the v2 bindings route', async () => {
  const posts: Array<{ url: string; body: unknown; directory: string | null }> = [];
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input), browser.location.origin);
    if (url.pathname === '/api/db/v2/bindings' && init?.method === 'POST') {
      const headers = new Headers(init.headers);
      posts.push({ url: url.pathname, body: JSON.parse(String(init.body)), directory: headers.get('x-opencode-directory') });
      return Response.json({ ok: true, binding: sharedBinding('team') });
    }
    return Response.json({});
  };
  const successSpy = spyOn(toast, 'success').mockImplementation(() => 'toast');
  try {
    setStores({ bindings: [], sharedBySlug: { team: sharedView('team') } });
    await renderPage();
    expect(container.textContent).toContain('team');
    expect(container.textContent).toContain('PostgreSQL');
    expect(container.textContent).toContain('Shared');
    expect(Array.from(container.querySelectorAll('button'))
      .some((entry) => entry.textContent?.trim() === 'Enable')).toBe(true);
    await openActions('Actions for team');
    await waitFor(() => document.querySelector('[role="menuitem"]') !== null);
    await act(async () => { menuItem('Enable').click(); });
    await waitFor(() => document.body.textContent?.includes('Enable team') === true);
    const confirm = Array.from(document.querySelectorAll('button'))
      .filter((entry) => entry.textContent?.trim() === 'Enable')
      .at(-1);
    if (!(confirm instanceof HTMLButtonElement)) throw new Error('Missing enable confirmation');
    await act(async () => { confirm.click(); });
    await waitFor(() => posts.length === 1);
    expect(posts[0]).toEqual({
      url: '/api/db/v2/bindings',
      body: { sharedSlug: 'team', readonly: true, dbhubVersion: '2.2.0' },
      directory,
    });
  } finally {
    successSpy.mockRestore();
  }
});

test('a shared definition conflicts with a same-named local binding instead of offering enable', async () => {
  setStores({
    bindings: [binding('orders')],
    sharedBySlug: { orders: sharedView('orders') },
  });
  await renderPage();
  expect(container.textContent).toContain('Name conflict');
  expect(container.textContent).toContain('orders is already used by a local binding in this project. Rename or remove it before enabling this shared database.');
  expect(Array.from(container.querySelectorAll('button'))
    .some((entry) => entry.textContent?.trim() === 'Enable')).toBe(false);
  expect(Array.from(container.querySelectorAll('button'))
    .some((entry) => entry.getAttribute('aria-label') === 'Edit binding: orders'
      && entry.textContent?.trim() === 'Edit binding')).toBe(true);
});

test('a shared-reference name conflict migration problem is shown in the user language', async () => {
  setStores({
    bindings: [binding('orders')],
    sharedBySlug: { orders: sharedView('orders') },
    migrationProblems: [
      'binding "orders": could not save the shared database reference "orders" (Another database binding already uses this name)',
    ],
  });
  await renderPage();
  const alert = container.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain('Shared library: orders is already used by another binding in this project.');
  expect(alert?.textContent).not.toContain('could not save the shared database reference');
});
