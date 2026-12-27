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
globalThis.fetch = async () => Response.json({});
const { act } = React;
const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { toast } = await import('@/components/ui');
const { SharedLibraryView } = await import('./SharedLibraryView');
const { useDbSharedStore } = await import('@/stores/useDbSharedStore');
const { useDbHealthStore } = await import('@/stores/useDbHealthStore');
const { useProjectsStore } = await import('@/stores/useProjectsStore');
const { requestSharedEdit } = await import('./sharedEditNavigation');
const { createProjectIdFromPath } = await import('@/lib/projectId');
type DbSharedView = import('@/lib/db-bindings/dsn').DbSharedView;
type DbSharedStoreState = ReturnType<typeof useDbSharedStore.getState>;

const initialShared = useDbSharedStore.getState();
const initialHealth = useDbHealthStore.getState();
const initialProjects = useProjectsStore.getState();
const container = document.createElement('div');
document.body.appendChild(container);
const root = createRoot(container);
const projectId = createProjectIdFromPath('/work/api');

const definitionOf = (alias: string, changes: Partial<DbSharedView> = {}): DbSharedView => ({
  slug: alias,
  alias,
  engine: 'postgresql',
  host: `${alias}.local`,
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
  ...changes,
});

const setShared = (overrides: Partial<DbSharedStoreState>) => {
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

test('renders scope labels, filters by search, and lists string problems', async () => {
  setShared({
    definitionsBySlug: {
      orders: definitionOf('orders', { projectIds: [projectId] }),
      billing: definitionOf('billing'),
      secretless: definitionOf('secretless', { status: 'missingSecret' }),
    },
    problems: ['shared/broken.toml: bad json'],
  });
  await renderView();
  expect(container.textContent).toContain('orders');
  expect(container.textContent).toContain('1 project');
  expect(container.textContent).toContain('billing');
  expect(container.textContent).toContain('All projects');
  expect(container.textContent).toContain('Credential missing');
  expect(container.textContent).toContain('Shared definition files need attention');
  expect(container.textContent).toContain('shared/broken.toml: bad json');
  expect(container.textContent).toContain('Damaged');
  expect(Array.from(container.querySelectorAll('button')).some((entry) => entry.textContent?.trim() === 'Replace')).toBe(false);

  const search = container.querySelector<HTMLInputElement>('input[placeholder="Search shared databases"]');
  if (!search) throw new Error('Missing shared search input');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    setter?.call(search, 'missing');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(container.textContent).toContain('No shared databases match "missing".');
  expect(container.textContent).not.toContain('orders.local');
  expect(container.textContent).not.toContain('Add shared database');
});

test('editing a shared definition locks the alias and always sends limits', async () => {
  const updates: Array<{ slug: string; input: Record<string, unknown> }> = [];
  setShared({
    definitionsBySlug: { orders: definitionOf('orders', { projectIds: [projectId] }) },
    updateShared: async (slug, input) => {
      updates.push({ slug, input: input as unknown as Record<string, unknown> });
      return { ok: true };
    },
  });
  const successSpy = spyOn(toast, 'success').mockImplementation(() => 'toast');
  try {
    await renderView();
    await openActions('orders');
    await waitFor(() => document.querySelector('[role="menuitem"]') !== null);
    await act(async () => { menuItem('Edit shared database').click(); });
    await waitFor(() => document.body.textContent?.includes('Edit orders') === true);
    const aliasInput = document.querySelector<HTMLInputElement>('input[placeholder="orders-db"]');
    expect(aliasInput?.value).toBe('orders');
    expect(aliasInput?.disabled).toBe(true);
    await act(async () => { button('Save shared database').click(); });
    await waitFor(() => updates.length === 1);
    expect(updates[0]?.slug).toBe('orders');
    expect(updates[0]?.input).toMatchObject({
      alias: 'orders',
      engine: 'postgresql',
      host: 'orders.local',
      database: 'shop',
      readonly: true,
      projectIds: [projectId],
    });
    expect(updates[0]?.input).toHaveProperty('maxRows');
    expect(updates[0]?.input).toHaveProperty('queryTimeout');
    await waitFor(() => document.body.textContent?.includes('Edit orders') === false);
  } finally {
    successSpy.mockRestore();
  }
});

test('a pending edit request opens the matching shared definition dialog', async () => {
  setShared({
    definitionsBySlug: {
      billing: definitionOf('billing'),
      orders: definitionOf('orders'),
    },
  });
  requestSharedEdit('billing');
  await renderView();
  await waitFor(() => document.body.textContent?.includes('Edit billing') === true);
  const aliasInput = document.querySelector<HTMLInputElement>('input[placeholder="orders-db"]');
  expect(aliasInput?.value).toBe('billing');
});

test('testing a shared definition probes it by slug with force', async () => {
  const probes: Array<{ slug: string; force: boolean }> = [];
  setShared({ definitionsBySlug: { orders: definitionOf('orders') } });
  useDbHealthStore.setState({
    byKey: {},
    probing: {},
    probeShared: mock(async (definition: string | Pick<DbSharedView, 'slug' | 'alias'>, _options?: { force?: boolean }) => {
      probes.push({ slug: typeof definition === 'string' ? definition : definition.slug, force: _options?.force === true });
      return { ok: true, at: 1, source: 'probe' as const, detail: 'connected' };
    }),
    forgetShared: () => {},
  });
  const successSpy = spyOn(toast, 'success').mockImplementation(() => 'toast');
  try {
    await renderView();
    await openActions('orders');
    await waitFor(() => document.querySelector('[role="menuitem"]') !== null);
    await act(async () => { menuItem('Test connection').click(); });
    await waitFor(() => probes.length === 1);
    expect(probes[0]).toEqual({ slug: 'orders', force: true });
    expect(successSpy).toHaveBeenCalled();
  } finally {
    successSpy.mockRestore();
  }
});

test('deleting a shared definition requires typing its name and reports failures', async () => {
  const errorSpy = spyOn(toast, 'error').mockImplementation(() => 'toast');
  const successSpy = spyOn(toast, 'success').mockImplementation(() => 'toast');
  const forgotten: string[] = [];
  const forget = mock((...args: unknown[]): void => {
    forgotten.push(String(args[0]));
  });
  let removed: string[] = [];
  let fail = true;
  setShared({
    definitionsBySlug: { orders: definitionOf('orders') },
    removeShared: async (slug) => {
      removed = [...removed, slug];
      return fail ? { ok: false, error: 'busy' } : { ok: true };
    },
  });
  useDbHealthStore.setState({
    byKey: {},
    probing: {},
    probeShared: async () => null,
    forgetShared: forget,
  });
  try {
    await renderView();
    await openActions('orders');
    await waitFor(() => document.querySelector('[role="menuitem"]') !== null);
    await act(async () => { menuItem('Delete').click(); });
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
    expect(forgotten).toEqual(['orders']);
  } finally {
    errorSpy.mockRestore();
    successSpy.mockRestore();
  }
});
