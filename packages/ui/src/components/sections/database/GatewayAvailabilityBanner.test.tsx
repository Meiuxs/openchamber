import { afterAll, afterEach, expect, test } from 'bun:test';
import { Window } from 'happy-dom';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser,
  document: browser.document,
  navigator: browser.navigator,
  localStorage: browser.localStorage,
  Node: browser.Node,
  Element: browser.Element,
  HTMLElement: browser.HTMLElement,
  Event: browser.Event,
});

const React = await import('react');
const { act } = React;
const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { GatewayAvailabilityBanner } = await import('./GatewayAvailabilityBanner');

const container = document.createElement('div');
document.body.appendChild(container);
const root = createRoot(container);

afterEach(async () => {
  await act(async () => root.render(null));
});

afterAll(async () => {
  await act(async () => root.unmount());
  browser.close();
});

const renderBanner = async (gateway: { available: boolean; reason?: string } | undefined) => {
  await act(async () => {
    root.render(
      <I18nProvider>
        <GatewayAvailabilityBanner gateway={gateway} />
      </I18nProvider>,
    );
  });
};

test('renders the runtime limitation and reason when the gateway is unavailable', async () => {
  await renderBanner({ available: false, reason: 'external OpenCode' });
  const text = document.body.textContent ?? '';
  expect(text).toContain('dbhub gateway tools are unavailable in this runtime');
  expect(text).toContain('external OpenCode');
  expect(text).toContain('legacy project MCP configuration is left untouched');
});

test('renders nothing when the gateway is available or unknown', async () => {
  await renderBanner({ available: true });
  expect(document.body.textContent).toBe('');
  await renderBanner(undefined);
  expect(document.body.textContent).toBe('');
});
