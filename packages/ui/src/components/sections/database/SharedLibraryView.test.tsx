import { afterAll, afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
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
globalThis.fetch = async () => Response.json({});
const { act } = React;
const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { toast } = await import('@/components/ui');
const { SharedLibraryView } = await import('./SharedLibraryView');
const { useDbSharedStore } = await import('@/stores/useDbSharedStore');
const { useDbHealthStore } = await import('@/stores/useDbHealthStore');
const { useProjectsStore } = await import('@/stores/useProjectsStore');
const { useMcpConfigStore } = await import('@/stores/useMcpConfigStore');
const { createProjectIdFromPath } = await import('@/lib/projectId');
type SharedDbDefinition = import('@/lib/db-bindings/dsn').SharedDbDefinition;

const initialShared = useDbSharedStore.getState();
const initialHealth = useDbHealthStore.getState();
const initialProjects = useProjectsStore.getState();
const initialMcp = useMcpConfigStore.getState();
const container = document.createElement('div');
document.body.appendChild(container);
const root = createRoot(container);
const projectId = createProjectIdFromPath('/work/api');

const definitionOf = (alias: string, changes: Partial<SharedDbDefinition> = {}): SharedDbDefinition => ({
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
  ...changes,
});

const setShared = (overrides: Partial<ReturnType<typeof useDbSharedStore.getState>>) => {
  useDbSharedStore.setState({
    definitionsBySlug: {},
    problems: [],
    loaded: true,
    loading: false,
    error: null,
    ensureLoaded: async () => true,
    reload: async () => true,
    createShared: async () => ({ ok: true }),
    updateShared: async () => ({ ok: true }),
    removeShared: async () => ({ ok: true }),
    ...overrides,
  });
};

beforeEach(() => {
  useProjectsStore.setState({
    projects: [
      { id: projectId, path: '/work/api', label: 'Team API' },
      { id: createProjectIdFromPath('/work/billing'), path: '/work/billing' },
    ],
    activeProjectId: projectId,
  });
  setShared({});
  useDbHealthStore.setState({
    byKey: {},
    probing: {},
    probeShared: async () => null,
    forgetShared: () => {},
  });
  useMcpConfigStore.setState({
    serversByDirectory: {},
    loadMcpConfigs: async () => true,
    createMcp: async () => ({ ok: true }),
  });
});

afterEach(async () => {
  await act(async () => root.render(null));
});

afterAll(async () => {
  globalThis.fetch = originalFetch;
  await act(async () => root.unmount());
  useDbSharedStore.setState(initialShared, true);
  useDbHealthStore.setState(initialHealth, true);
  useProjectsStore.setState(initialProjects, true);
  useMcpConfigStore.setState(initialMcp, true);
  browser.close();
});

const renderView = async () => {
  await act(async () => {
    root.render(<I18nProvider><SharedLibraryView /></I18nProvider>);
  });
};

const button = (label: string, scope: ParentNode = document): HTMLButtonElement => {
  const found = Array.from(scope.querySelectorAll('button'))
    .filter((entry) => entry.textContent?.trim() === label)
    .at(-1);
  if (!(found instanceof HTMLButtonElement)) throw new Error(`Missing button: ${label}`);
  return found;
};

const openActions = async (alias: string) => {
  const trigger = document.querySelector(`[aria-label="Actions for ${alias}"]`);
  if (!(trigger instanceof HTMLButtonElement)) throw new Error(`Missing actions for ${alias}`);
  await act(async () => {
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  });
};

const menuItem = (label: string, scope: ParentNode = document.body): HTMLElement => {
  const found = Array.from(scope.querySelectorAll('[role="menuitem"]'))
    .find((entry) => entry.textContent?.trim() === label);
  if (!(found instanceof HTMLElement)) throw new Error(`Missing menu item: ${label}`);
  return found;
};

const waitFor = async (predicate: () => boolean) => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await act(async () => { await Promise.resolve(); });
  }
  throw new Error('Condition not reached');
};

test('shows loading and error states with a retry action', async () => {
  setShared({ loaded: false, loading: true });
  await renderView();
  expect(container.textContent).toContain('Loading shared databases...');
  expect(container.textContent).not.toContain('No shared databases yet');

  let reloads = 0;
  setShared({
    loaded: false,
    loading: false,
    error: 'offline',
    reload: async () => {
      reloads += 1;
      return true;
    },
  });
  await renderView();
  expect(container.textContent).toContain('Could not load shared databases: offline');
  await act(async () => { button('Retry').click(); });
  expect(reloads).toBe(1);
});

test('renders scope labels, filters by search, and lists orphan problems', async () => {
  setShared({
    definitionsBySlug: {
      orders: definitionOf('orders', { projectIds: [projectId] }),
      billing: definitionOf('billing'),
    },
    problems: [{ alias: 'broken', error: 'bad json', kind: 'json' }],
  });
  await renderView();
  expect(container.textContent).toContain('orders');
  expect(container.textContent).toContain('1 project');
  expect(container.textContent).toContain('billing');
  expect(container.textContent).toContain('All projects');
  expect(container.textContent).toContain('Shared definition files need attention');
  expect(container.textContent).toContain('broken');
  expect(container.textContent).toContain('Damaged');

  const search = container.querySelector<HTMLInputElement>('input[placeholder="Search shared databases"]');
  if (!search) throw new Error('Missing shared search input');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    setter?.call(search, 'missing');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(container.textContent).toContain('No shared databases match "missing".');
  expect(container.textContent).not.toContain('orders.local');
});

test('replacing a damaged definition removes it and opens a prefilled dialog', async () => {
  let removed: string[] = [];
  setShared({
    problems: [{ alias: 'broken', error: 'bad json', kind: 'json' }],
    removeShared: async (alias) => {
      removed = [...removed, alias];
      return { ok: true };
    },
  });
  await renderView();
  await openActions('broken');
  await waitFor(() => document.querySelector('[role="menuitem"]') !== null);
  const replace = menuItem('Replace');
  await act(async () => { replace.click(); });
  await waitFor(() => removed.length === 1);
  await waitFor(() => document.querySelector<HTMLInputElement>('input[placeholder="orders-db"]') !== null);
  const aliasInput = document.querySelector<HTMLInputElement>('input[placeholder="orders-db"]');
  expect(aliasInput?.value).toBe('broken');
  expect(aliasInput?.disabled).toBe(true);
});

test('deleting a shared definition requires typing its name and reports failures', async () => {
  const errorSpy = spyOn(toast, 'error').mockImplementation(() => 'toast');
  const successSpy = spyOn(toast, 'success').mockImplementation(() => 'toast');
  let removed: string[] = [];
  let fail = true;
  setShared({
    definitionsBySlug: { orders: definitionOf('orders') },
    removeShared: async (alias) => {
      removed = [...removed, alias];
      return fail ? { ok: false, error: 'busy' } : { ok: true };
    },
  });
  try {
    await renderView();
    await openActions('orders');
    await waitFor(() => document.querySelector('[role="menuitem"]') !== null);
    const deleteItem = menuItem('Delete');
    await act(async () => { deleteItem.click(); });
    await waitFor(() => document.body.textContent?.includes('Delete orders?') === true);
    const confirm = button('Delete', document.body);
    expect(confirm.disabled).toBe(true);

    const input = document.querySelector<HTMLInputElement>('input[aria-label="Type the name to confirm"]');
    if (!input) throw new Error('Missing delete confirmation input');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(input, 'orders');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await waitFor(() => !button('Delete', document.body).disabled);
    await act(async () => { button('Delete', document.body).click(); });
    await waitFor(() => errorSpy.mock.calls.length > 0);
    expect(removed).toEqual(['orders']);
    expect(document.body.textContent).toContain('Delete orders?');

    fail = false;
    await waitFor(() => !button('Delete', document.body).disabled);
    await act(async () => { button('Delete', document.body).click(); });
    await waitFor(() => successSpy.mock.calls.length > 0);
    expect(document.body.textContent).not.toContain('Delete orders?');
  } finally {
    errorSpy.mockRestore();
    successSpy.mockRestore();
  }
});
