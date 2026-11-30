import { describe, expect, test } from 'bun:test';
// The extension bundle shares the workspace UI fixture for a DOM implementation.
import { Window } from '../../../ui/node_modules/happy-dom';

const window = new Window();
Object.assign(globalThis, {
  document: window.document,
  window,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  HTMLButtonElement: window.HTMLButtonElement,
  HTMLStyleElement: window.HTMLStyleElement,
  Node: window.Node,
  ResizeObserver: window.ResizeObserver,
  requestAnimationFrame: (callback: () => void) => window.requestAnimationFrame(callback),
  CSS: window.CSS,
});
window.document.body.innerHTML = '<div id="root"></div>';

await import('./main.ts');

const searchInput = () => {
  const field = window.document.querySelector<HTMLInputElement>('#root input');
  if (!field) throw new Error('search field was not mounted');
  return field;
};

const type = (value: string) => {
  const field = searchInput();
  field.value = value;
  field.dispatchEvent(new window.Event('input', { bubbles: true }));
};

describe('Code Map search', () => {
  test('keeps the text the user typed, short query included', async () => {
    type('l');
    expect(searchInput().value).toBe('l');
    type('lo');
    expect(searchInput().value).toBe('lo');
    await Promise.resolve();
    expect(searchInput().value).toBe('lo');
  });
});
