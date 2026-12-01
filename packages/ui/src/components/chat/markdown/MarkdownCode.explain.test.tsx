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
const { useInputStore } = await import('@/sync/input-store');
const { ChatSurfaceProvider } = await import('../ChatSurfaceContext');
const { ComposerPromptReadOnlyContext } = await import('@/lib/dictation/composerRecording');

const host = document.createElement('div');
document.body.append(host);
const root = createRoot(host);

afterAll(async () => {
  await act(() => root.unmount());
  browser.happyDOM.abort();
});

beforeEach(() => {
  useInputStore.setState({ pendingBtwComposerRequest: null });
});

const render = async (ui: React.ReactNode) => {
  await act(() => root.render(<I18nProvider>{ui}</I18nProvider>));
  await act(async () => {});
};

const explainButton = () => host.querySelector<HTMLElement>('[data-explain-code]');

const assistantCode = (content: string, purpose?: 'copy') => (
  <MarkdownContent
    content={content}
    directory="/repo"
    sessionId="parent-1"
    messageId="msg-1"
    uiBlocks
    settled
    enableFileReferences={false}
    purpose={purpose}
  />
);

test('a settled assistant code block offers Explain', async () => {
  await render(assistantCode('```ts\nconst answer = 42;\n```'));
  expect(explainButton()).not.toBeNull();
});

test('Explain sends the code to the side chat and submits it', async () => {
  await render(assistantCode('```ts\nconst answer = 42;\n```'));
  const button = explainButton();
  if (!button) throw new Error('Explain action is missing');
  await act(async () => {
    button.click();
  });

  const request = useInputStore.getState().consumePendingBtwComposerRequest('parent-1');
  expect(request?.submit).toBe(true);
  expect(request?.text).toContain('```ts\nconst answer = 42;\n```');
});

test('a code block outside a settled assistant message has no Explain', async () => {
  await render(
    <MarkdownContent content={'```ts\nconst answer = 42;\n```'} directory="/repo" enableFileReferences={false} />,
  );
  expect(explainButton()).toBeNull();
});

test('a peek surface has no Explain', async () => {
  await render(
    <ChatSurfaceProvider mode="peek">
      {assistantCode('```ts\nconst answer = 42;\n```')}
    </ChatSurfaceProvider>,
  );
  expect(explainButton()).toBeNull();
});

test('a read-only chat has no Explain', async () => {
  await render(
    <ComposerPromptReadOnlyContext.Provider value>
      {assistantCode('```ts\nconst answer = 42;\n```')}
    </ComposerPromptReadOnlyContext.Provider>,
  );
  expect(explainButton()).toBeNull();
});

test('an export render has no Explain', async () => {
  await render(assistantCode('```ts\nconst answer = 42;\n```', 'copy'));
  expect(explainButton()).toBeNull();
});

test('a diff block has no Explain', async () => {
  await render(assistantCode('```diff\n- old\n+ new\n```'));
  expect(explainButton()).toBeNull();
});
