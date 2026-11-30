import { afterEach, expect, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser, document: browser.document, navigator: browser.navigator, localStorage: browser.localStorage,
  Node: browser.Node, Element: browser.Element, HTMLElement: browser.HTMLElement,
  HTMLInputElement: browser.HTMLInputElement, HTMLTextAreaElement: browser.HTMLTextAreaElement,
  Event: browser.Event, FocusEvent: browser.FocusEvent, CustomEvent: browser.CustomEvent,
  MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver,
  getComputedStyle: browser.getComputedStyle.bind(browser),
  requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser), IS_REACT_ACT_ENVIRONMENT: true,
});
const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ home: '/test' }));
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { useMcpConfigStore } = await import('@/stores/useMcpConfigStore');
const { useMcpStore } = await import('@/stores/useMcpStore');
const { McpPage } = await import('./McpPage');
const container = document.createElement('div');
document.body.appendChild(container);
const root = createRoot(container);
afterEach(async () => {
  await act(async () => root.unmount());
  useMcpConfigStore.setState({ selectedMcpName: null, serversByDirectory: {} });
  fetchSpy.mockRestore();
  browser.close();
});

test('a server OpenChamber manages is shown read-only', async () => {
  useMcpStore.setState({ refresh: async () => {} });
  const managed = { name: 'codegraph', type: 'local' as const, command: ['node', 'codegraph.js', 'serve', '--mcp'], managed: true, scope: null };
  useMcpConfigStore.setState({
    selectedMcpName: 'codegraph',
    serversByDirectory: { __default__: [managed] },
    getMcpByName: () => useMcpConfigStore.getState().serversByDirectory.__default__?.[0] ?? null,
  });
  await act(async () => { root.render(<I18nProvider><McpPage /></I18nProvider>); });
  expect(container.textContent).toContain('node codegraph.js serve --mcp');
  expect(container.textContent).toContain('added by OpenChamber');
  const labels = [...container.querySelectorAll('button')].map((button) => button.textContent?.trim());
  expect(labels).not.toContain('Delete');
  expect(container.querySelectorAll('input').length).toBe(0);
});
