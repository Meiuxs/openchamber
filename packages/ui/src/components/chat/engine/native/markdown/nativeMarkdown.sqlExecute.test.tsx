import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser, document: browser.document, CustomEvent: browser.CustomEvent, navigator: browser.navigator,
  localStorage: browser.localStorage, sessionStorage: browser.sessionStorage,
  HTMLElement: browser.HTMLElement, HTMLAnchorElement: browser.HTMLAnchorElement, Element: browser.Element,
  Node: browser.Node, Text: browser.Text, SVGElement: browser.SVGElement, MutationObserver: browser.MutationObserver,
  DOMParser: browser.DOMParser, Event: browser.Event, MouseEvent: browser.MouseEvent,
  KeyboardEvent: browser.KeyboardEvent, Range: browser.Range, XMLSerializer: browser.XMLSerializer,
  IntersectionObserver: browser.IntersectionObserver, CSSStyleSheet: browser.CSSStyleSheet,
  getComputedStyle: browser.getComputedStyle.bind(browser), ResizeObserver: browser.ResizeObserver,
  requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
});
Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
Object.defineProperty(globalThis, 'customElements', { configurable: true, value: browser.customElements });

type ExecutePayload =
  | { ok: true; statements: Array<{ sql: string; rows: Array<{ n: number }>; count: number }> }
  | { ok: false; error: string; code?: string };
const originalFetch = globalThis.fetch;
let fetchCalls: Array<{ url: string; init: RequestInit }> = [];
let nextPayload: ExecutePayload = { ok: true, statements: [{ sql: 'SELECT 1 AS n;', rows: [{ n: 1 }], count: 1 }] };
// SAFETY: the test fetch handles every request the mounted markdown surface makes and returns Response objects.
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  fetchCalls.push({ url: String(input), init: init ?? {} });
  const url = new URL(String(input), browser.location.origin);
  if (url.pathname === '/api/db/v2/execute') {
    return new Response(JSON.stringify(nextPayload), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (url.pathname === '/api/fs/home') return Response.json({ home: '/home/test' });
  if (url.pathname === '/api/location') return Response.json({ directory, project: { directory } });
  if (url.pathname === '/api/config' || url.pathname === '/api/config/settings') return Response.json({ data: [] });
  if (url.pathname === '/api/session') return Response.json({ data: [], cursor: {} });
  if (url.pathname === '/api/session-warming') return Response.json({ revision: 0, enabled: false, minutes: 60, sessions: [] });
  return Response.json({}, { status: 404 });
}) as typeof fetch;

const { getDefaultTheme } = await import('@/lib/theme/themes');
const { IslandHub } = await import('../islandHub');
const { useDbBindingStore } = await import('@/stores/useDbBindingStore');
const { useDbSharedStore } = await import('@/stores/useDbSharedStore');
const { useSqlExecutionStore } = await import('@/stores/useSqlExecutionStore');
const { useDbHealthStore } = await import('@/stores/useDbHealthStore');
const { useInputStore } = await import('@/sync/input-store');
const { I18nProvider } = await import('@/lib/i18n');
const { NativeMarkdownView } = await import('./nativeMarkdown');
const { IslandHost } = await import('../IslandHost');
const { ChatSurfaceProvider } = await import('../../../ChatSurfaceContext');

const theme = getDefaultTheme(false);
const directory = '/repo';
const sessionId = 'ses_native';
const messageId = 'msg_native';
const SQL = '```sql\nSELECT 1 AS n;\n```';

const nativeHost = document.createElement('div');
const portalHost = document.createElement('div');
let portals: Root;

const bindingServer = (readonly: boolean) => ({
  id: 'dbh_orders', alias: 'orders', engine: 'postgresql' as const, host: 'localhost', port: '5432', database: 'shop',
  username: '', sslMode: '' as const, readonly, dbhubVersion: '2.1.0', maxRows: null, queryTimeout: 60,
  ssh: null, hasPassword: false, hasSshPassword: false, hasSshPassphrase: false, sharedSlug: null,
  disabled: false, status: 'ready' as const, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
});
const seedBindings = (bindings: Array<ReturnType<typeof bindingServer>>) => {
  useDbBindingStore.setState({
    stateByDirectory: { [directory]: { bindings, primaryId: null, sharedBySlug: {}, sharedProblems: [] } },
    primaryByDirectory: {},
    selectionBySession: {},
  });
};

beforeAll(() => {
  document.body.append(nativeHost, portalHost);
  portals = createRoot(portalHost);
});

afterAll(async () => {
  globalThis.fetch = originalFetch;
  await act(async () => { portals.unmount(); });
  browser.happyDOM.abort();
});

beforeEach(() => {
  fetchCalls = [];
  nextPayload = { ok: true, statements: [{ sql: 'SELECT 1 AS n;', rows: [{ n: 1 }], count: 1 }] };
  seedBindings([bindingServer(true)]);
  useDbBindingStore.setState({ primaryByDirectory: {}, selectionBySession: {} });
  useDbSharedStore.setState({ definitionsBySlug: {}, problems: [], loaded: true, loading: false, error: null });
  useSqlExecutionStore.setState({ byKey: {} });
  useDbHealthStore.setState({ byKey: {}, probing: {} });
  useInputStore.setState({ sessionSyntheticParts: new Map() });
});

const mount = async (content: string, options: { streaming?: boolean; surface?: 'default' | 'peek'; uiBlocks?: boolean } = {}) => {
  await act(async () => { portals.render(null); });
  const hub = new IslandHub();
  const view = new NativeMarkdownView({
    messageId,
    sessionId,
    directory,
    theme,
    uiBlocks: options.uiBlocks ?? true,
    enableFileReferences: false,
    surface: options.surface,
  }, hub);
  nativeHost.replaceChildren(view.element);
  await act(async () => {
    view.update(content, options.streaming ?? false);
    hub.commit();
    portals.render(
      <ChatSurfaceProvider mode={options.surface ?? 'default'}>
        <I18nProvider>
          <IslandHost hub={hub} />
        </I18nProvider>
      </ChatSurfaceProvider>,
    );
  });
  await act(async () => {});
  return view;
};

const unmount = async (view: import('./nativeMarkdown').NativeMarkdownView) => {
  await act(async () => { portals.render(null); });
  nativeHost.replaceChildren();
  view.dispose();
};

const waitFor = async (predicate: () => boolean) => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await act(async () => { await Promise.resolve(); });
  }
  throw new Error('The native SQL UI did not reach the expected state');
};

test('a settled native SQL block offers Run while streaming, peek and missing bindings do not', async () => {
  const streaming = await mount(SQL, { streaming: true });
  expect(streaming.element.querySelector('[data-sql-execute]')).toBeNull();
  await unmount(streaming);

  const settled = await mount(SQL);
  expect(settled.element.querySelector('[data-sql-execute]')).not.toBeNull();
  await unmount(settled);

  const peek = await mount(SQL, { surface: 'peek' });
  expect(peek.element.querySelector('[data-sql-execute]')).toBeNull();
  await unmount(peek);

  const nonSql = await mount('```ts\nconst answer = 42;\n```');
  expect(nonSql.element.querySelector('[data-sql-execute]')).toBeNull();
  await unmount(nonSql);

  seedBindings([]);
  const missing = await mount(SQL);
  expect(missing.element.querySelector('[data-sql-execute]')).toBeNull();
  await unmount(missing);
});

test('native SQL Run confirms then executes and records the result for AI', async () => {
  const view = await mount(SQL);
  try {
    const run = view.element.querySelector<HTMLElement>('[data-sql-execute]');
    expect(run).not.toBeNull();
    await act(async () => { run?.click(); });

    const confirm = document.querySelector<HTMLElement>('[data-sql-confirm]');
    expect(confirm).not.toBeNull();
    expect(confirm?.textContent).toContain('This binding is read-only');
    expect(fetchCalls.filter((call) => call.url.endsWith('/api/db/v2/execute'))).toHaveLength(0);

    const action = document.querySelector<HTMLElement>('[data-sql-confirm-action]');
    expect(action).not.toBeNull();
    await act(async () => { action?.click(); });
    await waitFor(() => view.element.querySelector('[data-sql-result]') !== null);

    const executeCalls = fetchCalls.filter((call) => call.url.endsWith('/api/db/v2/execute'));
    expect(executeCalls).toHaveLength(1);
    expect(JSON.parse(String(executeCalls[0]?.init.body))).toEqual({
      source: 'dbh_orders', sessionId, sql: 'SELECT 1 AS n;', confirmWrite: true,
    });
    expect(new Headers(executeCalls[0]?.init.headers).get('x-opencode-directory')).toBe(directory);

    const panel = view.element.querySelector('[data-sql-result]');
    expect(panel?.textContent).toContain('Done');
    expect(view.element.querySelectorAll('[data-sql-statement]')).toHaveLength(1);

    const parts = useInputStore.getState().sessionSyntheticParts.get(sessionId) ?? [];
    expect(parts).toHaveLength(1);
    expect(parts[0]?.text).toContain('SELECT 1 AS n;');
    expect(parts[0]?.text).toContain('n\n1');
  } finally {
    await unmount(view);
  }
});
