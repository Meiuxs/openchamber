import { afterAll, beforeEach, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser, document: browser.document, Event: browser.Event, CustomEvent: browser.CustomEvent, navigator: browser.navigator,
  localStorage: browser.localStorage, sessionStorage: browser.sessionStorage,
  HTMLElement: browser.HTMLElement, HTMLAnchorElement: browser.HTMLAnchorElement,
  Element: browser.Element, Node: browser.Node, Text: browser.Text,
  SVGElement: browser.SVGElement, customElements: browser.customElements,
  MutationObserver: browser.MutationObserver, DOMParser: browser.DOMParser,
  XMLSerializer: browser.XMLSerializer, IntersectionObserver: browser.IntersectionObserver,
  ResizeObserver: browser.ResizeObserver, requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser), IS_REACT_ACT_ENVIRONMENT: true,
});

const { MarkdownContent } = await import('../MarkdownRendererImpl');
const { I18nProvider } = await import('@/lib/i18n');
const { ChatSurfaceProvider } = await import('../ChatSurfaceContext');
const { ChatColumnSessionContext } = await import('../chatColumnSession');
const { useDbBindingStore } = await import('@/stores/useDbBindingStore');
const { useSqlExecutionStore } = await import('@/stores/useSqlExecutionStore');
const { useDbHealthStore } = await import('@/stores/useDbHealthStore');
const { useInputStore } = await import('@/sync/input-store');
const bindingServer = (readonly: boolean) => ({
  id: 'dbh_orders', alias: 'orders', engine: 'postgresql' as const, host: 'localhost', port: '5432', database: 'shop',
  username: '', sslMode: '' as const, readonly, dbhubVersion: '2.1.0', maxRows: null, queryTimeout: 60,
  ssh: null, hasPassword: false, hasSshPassword: false, hasSshPassphrase: false, sharedSlug: null,
  disabled: false, status: 'ready' as const, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
});
const seedBindings = (bindings: Array<ReturnType<typeof bindingServer>>) => {
  useDbBindingStore.setState({
    stateByDirectory: { '/repo': { bindings, primaryId: null, sharedBySlug: {}, sharedProblems: [] } },
    primaryByDirectory: {},
    selectionBySession: {},
  });
};

const originalFetch = globalThis.fetch;
let fetchCalls: Array<{ url: string; init: RequestInit }> = [];
type ExecutePayload =
  | { ok: true; statements: Array<{ sql: string; rows: Array<{ n: number }>; count: number }> }
  | { ok: false; error: string; code?: string };
let nextPayload: ExecutePayload = { ok: true, statements: [{ sql: 'SELECT 1 AS n;', rows: [{ n: 1 }], count: 1 }] };
let nextStatus = 200;
globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
  fetchCalls.push({ url: String(input), init: init ?? {} });
  return new Response(JSON.stringify(nextPayload), { status: nextStatus, headers: { 'Content-Type': 'application/json' } });
};

const host = document.createElement('div');
document.body.append(host);
const root = createRoot(host);

afterAll(async () => {
  await act(() => root.unmount());
  globalThis.fetch = originalFetch;
  browser.happyDOM.abort();
});

beforeEach(() => {
  fetchCalls = [];
  nextPayload = { ok: true, statements: [{ sql: 'SELECT 1 AS n;', rows: [{ n: 1 }], count: 1 }] };
  nextStatus = 200;
  seedBindings([]);
  useDbBindingStore.setState({ primaryByDirectory: {}, selectionBySession: {} });
  useSqlExecutionStore.setState({ byKey: {} });
  useDbHealthStore.setState({ byKey: {}, probing: {} });
  useInputStore.setState({ sessionSyntheticParts: new Map() });
});

const render = async (ui: React.ReactNode) => {
  await act(() => root.render(<I18nProvider>{ui}</I18nProvider>));
  await act(async () => {});
};

const waitFor = async (predicate: () => boolean) => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await act(async () => { await Promise.resolve(); });
  }
  throw new Error('The UI did not reach the expected state');
};

const executeButton = () => host.querySelector<HTMLElement>('[data-sql-execute]');

const clickRun = async () => {
  const button = executeButton();
  if (!button) throw new Error('Run action is missing');
  await act(async () => { button.click(); });
  await act(async () => {});
};

const confirmRun = async () => {
  const confirm = document.querySelector<HTMLElement>('[data-sql-confirm-action]');
  if (!confirm) throw new Error('Confirm action is missing');
  await act(async () => { confirm.click(); });
};

const runSql = async () => {
  await clickRun();
  if (document.querySelector('[data-sql-confirm-action]')) await confirmRun();
};

const assistantCode = (content: string, props: { settled?: boolean; purpose?: 'copy' } = {}) => (
  <MarkdownContent
    content={content}
    directory="/repo"
    sessionId="parent-1"
    messageId="msg-1"
    uiBlocks
    settled={props.settled ?? true}
    purpose={props.purpose}
    enableFileReferences={false}
  />
);

const SQL = '```sql\nSELECT 1 AS n;\n```';
const WRITE_SQL = '```sql\nUPDATE orders SET status = 1;\n```';

test('a settled assistant SQL block offers Run', async () => {
  seedBindings([bindingServer(true)]);
  await render(assistantCode(SQL));
  expect(executeButton()).not.toBeNull();
});

test('a streaming reply, peek surface, export render, non-SQL block or missing binding has no Run', async () => {
  seedBindings([bindingServer(true)]);
  await render(assistantCode(SQL, { settled: false }));
  expect(executeButton()).toBeNull();

  await render(<ChatSurfaceProvider mode="peek">{assistantCode(SQL)}</ChatSurfaceProvider>);
  expect(executeButton()).toBeNull();

  await render(assistantCode(SQL, { purpose: 'copy' }));
  expect(executeButton()).toBeNull();

  await render(assistantCode('```ts\nconst answer = 42;\n```'));
  expect(executeButton()).toBeNull();

  seedBindings([]);
  await render(assistantCode(SQL));
  expect(executeButton()).toBeNull();
});

test('a user message SQL block can run through the column session', async () => {
  seedBindings([bindingServer(true)]);
  await render(
    <ChatColumnSessionContext.Provider value={{ sessionId: 'ses_user', directory: '/repo' }}>
      <MarkdownContent content={SQL} directory="/repo" messageId="user-msg-1" settled enableFileReferences={false} />
    </ChatColumnSessionContext.Provider>,
  );
  expect(executeButton()).not.toBeNull();
});

test('a read-only binding executes directly and records the result for AI', async () => {
  seedBindings([bindingServer(true)]);
  await render(assistantCode(SQL));
  await clickRun();

  expect(document.querySelector('[data-sql-confirm]')).toBeNull();
  await waitFor(() => host.querySelector('[data-sql-result]') !== null);

  const executeCalls = fetchCalls.filter((call) => call.url.endsWith('/api/db/v2/execute'));
  expect(executeCalls).toHaveLength(1);
  expect(JSON.parse(String(executeCalls[0]?.init.body))).toEqual({
    source: 'dbh_orders', sessionId: 'parent-1', sql: 'SELECT 1 AS n;', confirmWrite: false,
  });
  expect(new Headers(executeCalls[0]?.init.headers).get('x-opencode-directory')).toBe('/repo');

  const panel = host.querySelector('[data-sql-result]');
  expect(panel?.textContent).toContain('Done');
  expect(panel?.textContent).toContain('1 rows');
  expect(host.querySelectorAll('[data-sql-statement]')).toHaveLength(1);

  const parts = useInputStore.getState().sessionSyntheticParts.get('parent-1') ?? [];
  expect(parts).toHaveLength(1);
  expect(parts[0]?.text).toContain('SELECT 1 AS n;');
  expect(parts[0]?.text).toContain('n\n1');
});

test('a read/write binding executes read statements directly', async () => {
  seedBindings([bindingServer(false)]);
  await render(assistantCode(SQL));
  await clickRun();

  expect(document.querySelector('[data-sql-confirm]')).toBeNull();
  await waitFor(() => host.querySelector('[data-sql-result]') !== null);
  expect(fetchCalls.filter((call) => call.url.endsWith('/api/db/v2/execute'))).toHaveLength(1);
});

test('a read/write binding asks for confirmation before a write', async () => {
  seedBindings([bindingServer(false)]);
  await render(assistantCode(WRITE_SQL));
  await clickRun();

  expect(document.querySelector('[data-sql-confirm]')).not.toBeNull();
  expect(document.querySelector('[data-sql-confirm]')?.textContent).toContain('This binding is read/write');
  expect(fetchCalls.filter((call) => call.url.endsWith('/api/db/v2/execute'))).toHaveLength(0);

  await confirmRun();
  await waitFor(() => host.querySelector('[data-sql-result]') !== null);

  const executeCalls = fetchCalls.filter((call) => call.url.endsWith('/api/db/v2/execute'));
  expect(executeCalls).toHaveLength(1);
  expect(JSON.parse(String(executeCalls[0]?.init.body))).toMatchObject({ sql: 'UPDATE orders SET status = 1;', confirmWrite: true });
});

test('a rejected write on a read-only binding is localized and still reaches the AI context', async () => {
  seedBindings([bindingServer(true)]);
  nextPayload = { ok: false, error: 'Read-only mode is enabled.', code: 'READONLY_VIOLATION' };
  await render(assistantCode(SQL));
  await runSql();
  await waitFor(() => host.querySelector('[data-sql-result]') !== null);

  const panel = host.querySelector('[data-sql-result]');
  expect(panel?.textContent).toContain('This binding is read-only, so the statement was rejected.');
  expect(panel?.textContent).toContain('Read-only mode is enabled.');

  const parts = useInputStore.getState().sessionSyntheticParts.get('parent-1') ?? [];
  expect(parts[0]?.text).toContain('SQL execution failed');
  expect(parts[0]?.text).toContain('Read-only mode is enabled.');
});

test('a transport failure leaves a health signal on the binding', async () => {
  seedBindings([bindingServer(true)]);
  nextStatus = 502;
  nextPayload = { ok: false, error: 'dbhub exited before answering' };
  await render(assistantCode(SQL));
  await runSql();
  await waitFor(() => host.querySelector('[data-sql-result]') !== null);

  const health = useDbHealthStore.getState().getHealth('/repo', 'dbh_orders');
  expect(health?.ok).toBe(false);
  expect(health?.source).toBe('execute');
  expect(health?.kind).toBe('connection');
  expect(health?.error).toBe('dbhub exited before answering');
});

test('a 4xx validation failure is not treated as a database outage', async () => {
  seedBindings([bindingServer(true)]);
  nextStatus = 400;
  nextPayload = { ok: false, error: 'A binding needs a valid name' };
  await render(assistantCode(SQL));
  await runSql();
  await waitFor(() => host.querySelector('[data-sql-result]') !== null);

  expect(useDbHealthStore.getState().getHealth('/repo', 'dbh_orders')).toBeUndefined();
});

test('a SQL error is not treated as a database outage', async () => {
  seedBindings([bindingServer(true)]);
  nextPayload = { ok: false, error: 'syntax error at or near "SELEC"', code: '42601' };
  await render(assistantCode(SQL));
  await runSql();
  await waitFor(() => host.querySelector('[data-sql-result]') !== null);

  expect(useDbHealthStore.getState().getHealth('/repo', 'dbh_orders')).toBeUndefined();
});

test('a successful query leaves a healthy signal on the binding', async () => {
  seedBindings([bindingServer(true)]);
  await render(assistantCode(SQL));
  await runSql();
  await waitFor(() => host.querySelector('[data-sql-result]') !== null);

  const health = useDbHealthStore.getState().getHealth('/repo', 'dbh_orders');
  expect(health?.ok).toBe(true);
  expect(health?.source).toBe('execute');
});
