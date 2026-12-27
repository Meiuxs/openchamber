import { afterAll, afterEach, expect, test } from 'bun:test';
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

const React = await import('react');
const { act } = React;
const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { RuntimeBanner } = await import('./RuntimeBanner');

const originalFetch = globalThis.fetch;
const container = document.createElement('div');
document.body.appendChild(container);
const root = createRoot(container);

afterEach(async () => {
  await act(async () => root.render(null));
  globalThis.fetch = originalFetch;
});

afterAll(async () => {
  await act(async () => root.unmount());
  browser.close();
});

const renderBanner = async () => {
  await act(async () => {
    root.render(
      <I18nProvider>
        <RuntimeBanner />
      </I18nProvider>,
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

const buttonWithText = (label: string): HTMLButtonElement => {
  const button = Array.from(document.querySelectorAll('button'))
    .find((entry) => entry.textContent?.trim() === label);
  if (!button) throw new Error(`Missing button: ${label}`);
  // SAFETY: querySelectorAll('button') returns button elements only.
  return button as HTMLButtonElement;
};

test('a missing runtime offers install and shows installing progress', async () => {
  const calls: Array<{ method: string; url: string; body: unknown }> = [];
  // SAFETY: the test fetch returns the payload shape the banner parses.
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ method: init?.method ?? 'GET', url: String(input), body: JSON.parse(String(init?.body ?? 'null')) });
    if (init?.method === 'POST') {
      return Response.json({
        ok: true,
        state: { phase: 'installing', version: '2.2.0', startedAt: 1798339301095 },
      });
    }
    return Response.json({ ok: true, state: { phase: 'idle', version: '2.2.0' } });
  }) as typeof fetch;

  await renderBanner();
  await waitFor(() => document.body.textContent?.includes('dbhub is not installed.') === true);
  expect(calls.filter((call) => call.method === 'GET').length).toBe(1);
  await act(async () => { buttonWithText('Install dbhub').click(); });
  await waitFor(() => document.body.textContent?.includes('Installing dbhub 2.2.0') === true);
  const post = calls.find((call) => call.method === 'POST');
  expect(post?.url).toBe('/api/db/v2/runtime/install');
  expect(post?.body).toEqual({});
  expect(Array.from(document.querySelectorAll('button')).some((entry) => entry.textContent?.trim() === 'Install dbhub')).toBe(false);
});

test('a failed install offers retry and mirror retry, and reports install start failures', async () => {
  const calls: Array<{ method: string; url: string; body: unknown }> = [];
  let postCount = 0;
  // SAFETY: the test fetch returns the payload shapes the banner parses.
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ method: init?.method ?? 'GET', url: String(input), body: JSON.parse(String(init?.body ?? 'null')) });
    if (init?.method === 'POST') {
      postCount += 1;
      if (postCount === 1) return Response.json({ ok: false, error: 'no npm available' }, { status: 500 });
      return Response.json({ ok: true, state: { phase: 'success', version: '2.2.0', source: 'managed' } });
    }
    return Response.json({
      ok: true,
      state: { phase: 'failed', version: '2.2.0', error: 'disk full' },
    });
  }) as typeof fetch;

  await renderBanner();
  await waitFor(() => document.body.textContent?.includes('dbhub installation failed: disk full') === true);
  expect(buttonWithText('Retry').disabled).toBe(false);
  expect(buttonWithText('Retry with npmmirror mirror').disabled).toBe(false);

  await act(async () => { buttonWithText('Retry').click(); });
  await waitFor(() => document.body.textContent?.includes('Could not start the dbhub install: no npm available') === true);

  await act(async () => { buttonWithText('Retry with npmmirror mirror').click(); });
  await waitFor(() => document.body.textContent?.includes('dbhub 2.2.0 is installed.') === true);
  const posts = calls.filter((call) => call.method === 'POST');
  expect(posts[0]?.body).toEqual({});
  expect(posts[1]?.body).toEqual({ registry: 'npmmirror' });
  expect(document.body.textContent).not.toContain('Install dbhub');
});

test('an installed runtime with numeric timestamps renders as ready without an install error', async () => {
  // SAFETY: the test fetch returns the payload shape the server sends for a
  // managed install: phase/version strings and numeric epoch timestamps.
  globalThis.fetch = (async () => Response.json({
    ok: true,
    state: {
      phase: 'success',
      version: '2.2.0',
      source: 'managed',
      startedAt: 1798339301095,
      finishedAt: 1798339301095,
    },
  })) as typeof fetch;

  await renderBanner();
  await waitFor(() => document.body.textContent?.includes('dbhub 2.2.0 is installed.') === true);
  expect(document.body.textContent).not.toContain('Could not start the dbhub install');
  expect(document.body.textContent).not.toContain('HTTP 200');
  expect(Array.from(document.querySelectorAll('button')).some((entry) => entry.textContent?.trim() === 'Install dbhub')).toBe(false);
});

test('a detected runtime on a fresh server is ready without starting an install', async () => {
  // SAFETY: the test fetch returns the status of a managed runtime resolved
  // right after server startup, where the install phase has not run yet.
  globalThis.fetch = (async () => Response.json({
    ok: true,
    state: { phase: 'idle', version: '2.2.0', source: 'managed' },
  })) as typeof fetch;

  await renderBanner();
  await waitFor(() => document.body.textContent?.includes('dbhub 2.2.0 is installed.') === true);
  expect(document.body.textContent).not.toContain('dbhub is not installed.');
  expect(Array.from(document.querySelectorAll('button')).some((entry) => entry.textContent?.trim() === 'Install dbhub')).toBe(false);
});

test('a missing runtime route stays non-blocking and renders nothing', async () => {
  // SAFETY: the test fetch returns the error shape used by requestDbRuntime.
  globalThis.fetch = (async () => Response.json({ ok: false, error: 'not found' }, { status: 404 })) as typeof fetch;
  await renderBanner();
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  expect(document.body.textContent).toBe('');
});
