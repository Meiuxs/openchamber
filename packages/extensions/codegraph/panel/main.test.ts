import { describe, expect, test } from 'bun:test';
// The extension bundle shares the workspace UI fixture for a DOM implementation.
import type { JsonValue } from '@openchamber/sdk';
import { Window } from '../../../ui/node_modules/happy-dom';

const window = new Window();

const THEME_TOKENS = {
  background: '#111',
  elevated: '#1a1a1a',
  foreground: '#eee',
  muted: '#666',
  subtle: '#222',
  border: '#333',
  hover: '#2a2a2a',
  selection: '#334',
  focus: '#4af',
  primary: '#4af',
  font: 'SF Pro Text, sans-serif',
  mutedSurface: '#f4f4f5',
  elevatedForeground: '#111111',
  active: '#e5e5e5',
  selectionForeground: '#111111',
  primaryForeground: '#ffffff',
  primaryText: '#123456',
  successText: '#224433',
  warningText: '#664422',
  errorText: '#882233',
  infoText: '#334488',
  success: '#16a34a',
  warning: '#d97706',
  error: '#dc2626',
  info: '#2563eb',
  mono: 'Menlo, monospace',
  radius: '0.5625rem',
};

const serviceRoutes = new Map<string, (query: URLSearchParams) => JsonValue>();
const requests: Array<{ path: string; query: Record<string, string> }> = [];
let currentDirectory = '/repo';

const deliver = (data: JsonValue): void => {
  const event = new window.MessageEvent('message', { data });
  Object.defineProperty(event, 'source', { value: parent });
  window.dispatchEvent(event);
};

const reply = (id: string, payload: JsonValue): void => {
  deliver({ channel: 'openchamber.sdk', v: 1, type: 'result', id, ok: true, payload });
};

const parent = {
  postMessage: (message: any): void => {
    if (message.type === 'service-request') {
      requests.push({ path: message.payload.path, query: message.payload.query });
      const handler = serviceRoutes.get(message.payload.path);
      const body = JSON.stringify(handler
        ? handler(new URLSearchParams(message.payload.query))
        : { ok: false, error: { code: 'not-found', message: 'unknown route' } });
      reply(message.id, { status: 200, body });
      return;
    }
    if (message.type === 'workspace-read') {
      reply(message.id, { kind: 'projects', state: 'ready', projects: [{ id: currentDirectory, name: 'Repo', directory: currentDirectory }] });
      return;
    }
    if (message.type === 'storage') {
      const stored = { storage: true, op: message.payload.op };
      reply(message.id, message.payload.op === 'get' ? { ...stored, found: false } : stored);
    }
  },
};

Object.defineProperty(window, 'parent', { configurable: true, get: () => parent });
Object.assign(globalThis, {
  document: window.document,
  window,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  HTMLButtonElement: window.HTMLButtonElement,
  HTMLStyleElement: window.HTMLStyleElement,
  MessageEvent: window.MessageEvent,
  Node: window.Node,
  ResizeObserver: window.ResizeObserver,
  requestAnimationFrame: (callback: () => void) => window.requestAnimationFrame(callback),
  CSS: window.CSS,
});
window.document.body.innerHTML = '<div id="root"></div>';

await import('./main.ts');

const ready = (directory: string, locale = 'en'): void => {
  currentDirectory = directory;
  deliver({
    channel: 'openchamber.sdk',
    v: 1,
    type: 'ready',
    payload: {
      theme: { mode: 'dark', tokens: THEME_TOKENS },
      locale,
      directory,
      session: null,
      surface: 'panel',
      connection: { connected: false, account: '' },
      settings: {},
      item: null,
    },
  });
};

const settle = async (): Promise<void> => {
  for (let index = 0; index < 16; index += 1) await Promise.resolve();
};

const searchInput = (): HTMLInputElement => {
  const field = window.document.querySelector<HTMLInputElement>('#root input');
  if (!field) throw new Error('search field was not mounted');
  return field;
};

const type = (value: string): void => {
  const field = searchInput();
  field.value = value;
  field.dispatchEvent(new window.Event('input', { bubbles: true }));
};

const text = (): string => window.document.querySelector('#root')?.textContent ?? '';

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

describe('Code Map states', () => {
  test('asks for an install instead of showing a search form when no CLI exists', async () => {
    serviceRoutes.set('/status', () => ({ ok: true, data: { availability: 'no-cli', initialized: false } }));

    ready('/repo-no-cli');
    await settle();

    expect(window.document.querySelector<HTMLElement>('.cm-filters')?.hidden).toBe(true);
    expect(text()).toContain('CodeGraph CLI is not installed');
    expect(text()).toContain('npm install -g @colbymchenry/codegraph');
  });

  test('explains an unsupported Node runtime and hides the search form', async () => {
    serviceRoutes.set('/status', () => ({
      ok: true,
      data: { availability: 'node-unsupported', initialized: false, reason: '26.0.0' },
    }));

    ready('/repo-node');
    await settle();

    expect(window.document.querySelector<HTMLElement>('.cm-filters')?.hidden).toBe(true);
    expect(text()).toContain('CodeGraph cannot run on this Node.js version');
    expect(text()).toContain('Node 26.0.0');
  });

  test('shows a CLI status failure instead of calling it a timeout', async () => {
    serviceRoutes.set('/status', () => ({ ok: false, error: { code: 'cli-failed', message: 'database is locked' } }));

    ready('/repo-broken');
    await settle();

    expect(text()).toContain('database is locked');
    expect(text()).not.toContain('timed out');
  });

  test('turns a missing index into the panel hint instead of the raw CLI text', async () => {
    serviceRoutes.set('/status', () => ({ ok: true, data: { availability: 'ready', initialized: true, version: '1.6.7', nodeCount: 1, fileCount: 1 } }));
    serviceRoutes.set('/query', () => ({ ok: false, error: { code: 'not-indexed', message: 'No .codegraph/ index exists here' } }));

    ready('/repo-unindexed');
    await settle();
    type('add');
    await settle();

    expect(text()).toContain('Open the project once and confirm indexing');
    expect(text()).not.toContain('No .codegraph/ index exists here');
  });

  test('opens a symbol and renders its source lines', async () => {
    serviceRoutes.set('/status', () => ({ ok: true, data: { availability: 'ready', initialized: true, version: '1.6.7', nodeCount: 3, fileCount: 1 } }));
    serviceRoutes.set('/query', () => ({
      ok: true,
      data: [{ name: 'add', kind: 'function', filePath: 'src/math.ts', startLine: 1, endLine: 1, signature: '(a: number)', isExported: true, language: 'typescript' }],
    }));
    serviceRoutes.set('/graph', () => ({ ok: true, data: { symbol: 'add', callers: [], callees: [] } }));
    serviceRoutes.set('/impact', () => ({ ok: true, data: { symbol: 'add', depth: 0, nodeCount: 0, edgeCount: 0, affected: [] } }));
    serviceRoutes.set('/node', () => ({
      ok: true,
      data: { node: { name: 'add', kind: 'function', filePath: 'src/math.ts', startLine: 1 }, source: 'export const add = (a: number) => a + b;', callers: [], callees: [] },
    }));

    ready('/repo-symbol');
    await settle();
    type('add');
    await settle();

    const row = window.document.querySelector<HTMLElement>('.cm-list .cm-node');
    expect(row).not.toBeNull();
    row?.click();
    await settle();

    expect(requests.some((request) => request.path === '/node')).toBe(true);
    expect(window.document.querySelector('.cm-source')?.textContent).toContain('export const add');
    expect(window.document.querySelector('.cm-source')?.textContent).toContain('1');
  });

  test('hides cycles and the test filter before CodeGraph 1.6.3', async () => {
    serviceRoutes.set('/status', () => ({ ok: true, data: { availability: 'ready', initialized: true, version: '1.6.0', nodeCount: 1, fileCount: 1 } }));

    ready('/repo-old');
    await settle();

    expect(window.document.querySelector('[data-id="files"]')).not.toBeNull();
    expect(window.document.querySelector('[data-id="cycles"]')).toBeNull();
    expect(text()).not.toContain('Tests only');
  });

  test('shows cycles and the test filter from CodeGraph 1.6.3', async () => {
    serviceRoutes.set('/status', () => ({ ok: true, data: { availability: 'ready', initialized: true, version: '1.6.3', nodeCount: 1, fileCount: 1 } }));
    serviceRoutes.set('/files', () => ({ ok: true, data: [{ path: 'src/math.ts' }, { path: 'src/math.test.ts' }] }));

    ready('/repo-new');
    await settle();

    expect(window.document.querySelector('[data-id="cycles"]')).not.toBeNull();
    const filesTab = window.document.querySelector<HTMLElement>('[data-id="files"]');
    filesTab?.click();
    await settle();

    expect(text()).toContain('src/math.test.ts');
    expect(text()).toContain('Tests only');
  });
});
