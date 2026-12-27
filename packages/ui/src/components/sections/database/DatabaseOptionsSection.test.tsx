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
const { DatabaseOptionsSection } = await import('./DatabaseOptionsSection');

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

const waitFor = async (predicate: () => boolean) => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await act(async () => { await Promise.resolve(); });
  }
  throw new Error('Condition not reached');
};

const renderSection = async () => {
  await act(async () => {
    root.render(
      <I18nProvider>
        <DatabaseOptionsSection />
      </I18nProvider>,
    );
  });
};

const inputByLabel = (label: string): HTMLInputElement => {
  const input = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  if (!input) throw new Error(`Missing input: ${label}`);
  return input;
};

const setInput = async (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

const buttonWithText = (label: string): HTMLButtonElement => {
  const button = Array.from(document.querySelectorAll('button'))
    .find((entry) => entry.textContent?.trim() === label);
  if (!button) throw new Error(`Missing button: ${label}`);
  // SAFETY: querySelectorAll('button') returns button elements only.
  return button as HTMLButtonElement;
};

test('loads options, warns about fallback secret storage and saves edits through PUT', async () => {
  const calls: Array<{ method: string; url: string; body: unknown }> = [];
  // SAFETY: the test fetch returns the payload shape the section parses.
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ method: init?.method ?? 'GET', url: String(input), body: JSON.parse(String(init?.body ?? 'null')) });
    if (init?.method === 'PUT') {
      return Response.json({
        ok: true,
        options: { defaultMaxRows: 0, exportDir: '/exports', announceAccessPolicy: false },
        secretStorage: 'file',
      });
    }
    return Response.json({
      ok: true,
      options: { defaultMaxRows: 200, exportDir: '', announceAccessPolicy: true },
      secretStorage: 'file',
    });
  }) as typeof fetch;

  await renderSection();
  await waitFor(() => inputByLabel('Default max rows').value === '200');
  expect(document.body.textContent).toContain('Secrets are stored in a local fallback file');

  await setInput(inputByLabel('Default max rows'), '0');
  await setInput(inputByLabel('Export directory'), '/exports');
  const announceText = Array.from(document.querySelectorAll<HTMLElement>('span')).find(
    (node) => node.textContent === 'Announce access policy to sessions',
  );
  if (!announceText) throw new Error('Missing announce label');
  await act(async () => { announceText.click(); });
  await act(async () => { buttonWithText('Save').click(); });
  await waitFor(() => calls.some((call) => call.method === 'PUT'));

  const put = calls.find((call) => call.method === 'PUT');
  expect(put?.url).toBe('/api/db/v2/options');
  expect(put?.body).toEqual({ defaultMaxRows: 0, exportDir: '/exports', announceAccessPolicy: false });
  await waitFor(() => document.body.textContent?.includes('Database options saved.') === true);
});

test('rejects a non-integer max rows value without sending a request', async () => {
  const calls: Array<{ method: string }> = [];
  // SAFETY: the test fetch returns the payload shape the section parses.
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    calls.push({ method: init?.method ?? 'GET' });
    return Response.json({
      ok: true,
      options: { defaultMaxRows: 200, exportDir: '', announceAccessPolicy: true },
      secretStorage: 'system',
    });
  }) as typeof fetch;

  await renderSection();
  await waitFor(() => inputByLabel('Default max rows').value === '200');
  await setInput(inputByLabel('Default max rows'), '-1');
  await act(async () => { buttonWithText('Save').click(); });
  expect(calls.some((call) => call.method === 'PUT')).toBe(false);
  expect(document.body.textContent).toContain('Maximum rows must be an integer of 0 or more.');

  await setInput(inputByLabel('Default max rows'), 'abc');
  await act(async () => { buttonWithText('Save').click(); });
  expect(calls.some((call) => call.method === 'PUT')).toBe(false);
});

test('a failed options load hides the form and retries instead of saving defaults', async () => {
  let fail = true;
  // SAFETY: the test fetch returns the error shape used by requestDbOptions.
  globalThis.fetch = (async () => {
    if (fail) return Response.json({ ok: false, error: 'offline' }, { status: 500 });
    return Response.json({
      ok: true,
      options: { defaultMaxRows: 200, exportDir: '', announceAccessPolicy: true },
      secretStorage: 'system',
    });
  }) as typeof fetch;
  await renderSection();
  await waitFor(() => document.body.textContent?.includes('offline') === true);
  expect(document.body.textContent).toContain('Database options error: offline');
  expect(Array.from(document.querySelectorAll('button'))
    .some((entry) => entry.textContent?.trim() === 'Save')).toBe(false);

  fail = false;
  await act(async () => { buttonWithText('Retry').click(); });
  await waitFor(() => inputByLabel('Default max rows').value === '200');
  expect(buttonWithText('Save').disabled).toBe(true);
});
