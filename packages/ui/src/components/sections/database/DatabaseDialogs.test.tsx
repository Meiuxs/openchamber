import { afterAll, afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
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
const { toast } = await import('@/components/ui');
const { BindingDialog } = await import('./BindingDialog');
const { EnableSharedBindingDialog } = await import('./EnableSharedBindingDialog');
const { SharedPointerDialog } = await import('./SharedPointerDialog');
const { useMcpConfigStore } = await import('@/stores/useMcpConfigStore');
const { useProjectsStore } = await import('@/stores/useProjectsStore');
const { emptySpec } = await import('./bindingSpec');
type DbBindingSpec = import('@/lib/db-bindings/dsn').DbBindingSpec;
type SharedDbDefinition = import('@/lib/db-bindings/dsn').SharedDbDefinition;
type McpServerWithScope = import('@/stores/useMcpConfigStore').McpServerWithScope;

const originalFetch = globalThis.fetch;
const initialProjects = useProjectsStore.getState();
const initialMcp = useMcpConfigStore.getState();
const container = document.createElement('div');
document.body.appendChild(container);
const root = createRoot(container);

beforeEach(() => {
  useProjectsStore.setState({
    projects: [
      { id: 'path_a', path: '/work/api' },
      { id: 'path_b', path: '/work/billing' },
    ],
    activeProjectId: 'path_a',
  });
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
  await act(async () => root.render(null));
  document.body.innerHTML = '';
  document.body.appendChild(container);
});
afterAll(async () => {
  await act(async () => root.unmount());
  useProjectsStore.setState(initialProjects, true);
  useMcpConfigStore.setState(initialMcp, true);
  browser.close();
});

const specWith = (changes: Partial<DbBindingSpec> = {}): DbBindingSpec => ({
  ...emptySpec(),
  alias: 'orders',
  engine: 'postgresql',
  host: 'old-db.local',
  port: '5432',
  database: 'shop',
  username: 'svc',
  password: 'pass',
  ...changes,
});

const definitionOf = (changes: Partial<SharedDbDefinition> = {}): SharedDbDefinition => ({
  alias: 'orders',
  engine: 'postgresql',
  host: 'old-db.local',
  port: '5432',
  database: 'shop',
  username: 'svc',
  password: 'pass',
  sslMode: '',
  version: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  readonlyConfigPath: '/data/dbhub-shared/orders.readonly.toml',
  readwriteConfigPath: '/data/dbhub-shared/orders.readwrite.toml',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...changes,
});

// SAFETY: the fixture supplies every mcp server field the dialogs read.
const pointerServer = (changes: Partial<McpServerWithScope> = {}): McpServerWithScope => ({
  name: 'dbhub-orders',
  type: 'local',
  command: ['npx', '-y', '@bytebase/dbhub@2.1.0', '--config', '/data/dbhub-shared/orders.readonly.toml', '--transport', 'stdio'],
  environment: {
    OPENCHAMBER_DB_SHARED: 'orders',
    OPENCHAMBER_DB_READONLY: '1',
    OPENCHAMBER_DB_REVISION: '2026-01-01T00:00:00.000Z',
  },
  disabled: false,
  scope: 'project',
  ...changes,
}) as McpServerWithScope;

const buttonWithText = (label: string): HTMLButtonElement => {
  const button = Array.from(document.querySelectorAll('button'))
    .find((entry) => entry.textContent?.trim() === label);
  if (!button) throw new Error(`Missing button: ${label}`);
  // SAFETY: querySelectorAll('button') returns button elements only.
  return button as HTMLButtonElement;
};

const inputWithPlaceholder = (placeholder: string): HTMLInputElement => {
  const input = document.querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`);
  if (!input) throw new Error(`Missing input: ${placeholder}`);
  return input;
};

const setNativeValue = (element: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const prototype = element instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  if (!setter) throw new Error('Missing native value setter');
  setter.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
};

const waitFor = async (predicate: () => boolean) => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await act(async () => { await Promise.resolve(); });
  }
  throw new Error('Condition not reached');
};

test('a shared save sends the selected scope and keeps the dialog open on failure', async () => {
  const errorSpy = spyOn(toast, 'error').mockImplementation(() => 'toast');
  const successSpy = spyOn(toast, 'success').mockImplementation(() => 'toast');
  const calls: Array<{ spec: DbBindingSpec; projectIds?: string[]; distribute: boolean }> = [];
  let shouldFail = true;
  let closed = 0;
  try {
    const onSave = async (spec: DbBindingSpec, projectIds?: string[], options?: { distribute: boolean }) => {
      calls.push({ spec, projectIds, distribute: options?.distribute === true });
      return shouldFail
        ? { ok: false as const, error: 'disk full' }
        : { ok: true as const };
    };
    await act(async () => {
      root.render(
        <I18nProvider>
          <BindingDialog
            open
            mode="shared"
            spec={specWith()}
            existingName={null}
            existingAliases={[]}
            directory={null}
            npmRegistry=""
            isPrimary={false}
            showPrimarySwitch={false}
            defaultProjectId="path_a"
            onSave={onSave}
            onClose={() => { closed += 1; }}
          />
        </I18nProvider>,
      );
    });

    await act(async () => { buttonWithText('Save shared database').click(); });
    await waitFor(() => calls.length === 1);
    expect(calls[0]?.projectIds).toEqual(['path_a']);
    expect(calls[0]?.distribute).toBe(true);
    expect(closed).toBe(0);
    expect(errorSpy).toHaveBeenCalled();
    const saveButton = buttonWithText('Save shared database');
    expect(saveButton.disabled).toBe(false);

    shouldFail = false;
    await act(async () => { saveButton.click(); });
    await waitFor(() => calls.length === 2);
    expect(closed).toBe(1);
    expect(successSpy).toHaveBeenCalled();
  } finally {
    errorSpy.mockRestore();
    successSpy.mockRestore();
  }
});

test('pasting a DSN derives the alias until the user edits the alias', async () => {
  await act(async () => {
    root.render(
      <I18nProvider>
        <BindingDialog
          open
          spec={{ ...emptySpec() }}
          existingName={null}
          existingAliases={[]}
          directory="/work/api"
          npmRegistry=""
          isPrimary={false}
          showPrimarySwitch={false}
          onClose={() => {}}
        />
      </I18nProvider>,
    );
  });
  const textarea = document.querySelector('textarea');
  if (!textarea) throw new Error('Missing DSN textarea');
  await act(async () => {
    setNativeValue(textarea, 'postgresql://svc:pass@db.local:5433/orders');
  });
  expect(inputWithPlaceholder('orders-db').value).toBe('orders');
  expect(inputWithPlaceholder('db-internal.local').value).toBe('db.local');
  expect(inputWithPlaceholder('svc_agent').value).toBe('svc');

  await act(async () => {
    setNativeValue(inputWithPlaceholder('orders-db'), 'custom');
  });
  await act(async () => {
    setNativeValue(textarea, 'mysql://svc:pass@db2.local:3306/shop');
  });
  expect(inputWithPlaceholder('orders-db').value).toBe('custom');
  expect(inputWithPlaceholder('db-internal.local').value).toBe('db2.local');
  expect(buttonWithText('MySQL').getAttribute('aria-pressed')).toBe('true');
  expect(buttonWithText('PostgreSQL').getAttribute('aria-pressed')).toBe('false');
});

test('a local save restores the previous TOML when the MCP update fails', async () => {
  const fetchCalls: Array<{ url: string; body: string }> = [];
  // SAFETY: the test fetch implements the request init fields and response shape the dialog reads.
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/api/db/binding')) {
      fetchCalls.push({ url, body: String(init?.body ?? '') });
      return Response.json({ ok: true, path: '/work/api/.opencode/dbhub/dbhub-orders.toml' });
    }
    return Response.json({ ok: true });
  }) as typeof fetch;
  let updated = 0;
  let created = 0;
  let deleted = 0;
  useMcpConfigStore.setState({
    serversByDirectory: {
      '/work/api': [{
        name: 'dbhub-orders',
        type: 'local',
        command: ['npx', '-y', '@bytebase/dbhub@2.1.0', '--config', '/work/api/.opencode/dbhub/dbhub-orders.toml', '--transport', 'stdio'],
        environment: { DSN: 'postgresql://svc:pass@old-db.local:5432/shop', OPENCHAMBER_DB_READONLY: '1' },
        disabled: false,
        scope: 'project',
      }],
    },
    updateMcp: async () => {
      updated += 1;
      return { ok: false, message: 'update denied' };
    },
    createMcp: async () => {
      created += 1;
      return { ok: true };
    },
    deleteMcp: async () => {
      deleted += 1;
      return { ok: true };
    },
    loadMcpConfigs: async () => true,
  });
  const errorSpy = spyOn(toast, 'error').mockImplementation(() => 'toast');
  let closed = 0;
  try {
    await act(async () => {
      root.render(
        <I18nProvider>
          <BindingDialog
            open
            spec={specWith()}
            existingName="dbhub-orders"
            existingAliases={['orders']}
            directory="/work/api"
            npmRegistry=""
            isPrimary={false}
            showPrimarySwitch={false}
            onClose={() => { closed += 1; }}
          />
        </I18nProvider>,
      );
    });
    await act(async () => { setNativeValue(inputWithPlaceholder('db-internal.local'), 'new-db.local'); });
    await act(async () => { buttonWithText('Save binding').click(); });
    await waitFor(() => errorSpy.mock.calls.length > 0);

    expect(updated).toBe(1);
    expect(created).toBe(0);
    expect(deleted).toBe(0);
    expect(closed).toBe(0);
    expect(fetchCalls).toHaveLength(2);
    expect(fetchCalls[0]?.body).toContain('new-db.local');
    expect(fetchCalls[1]?.body).toContain('old-db.local');
  } finally {
    errorSpy.mockRestore();
  }
});

test('a test response that arrives after the draft changed is ignored', async () => {
  let release: (() => void) | undefined;
  // SAFETY: the test fetch returns valid Response objects for the dialog's health probe.
  globalThis.fetch = (async (input: string | URL | Request) => {
    if (String(input).includes('/api/db/test')) {
      await new Promise<void>((resolve) => { release = resolve; });
      return Response.json({ ok: true, detail: 'OK-STALE' });
    }
    return Response.json({ ok: true });
  }) as typeof fetch;
  await act(async () => {
    root.render(
      <I18nProvider>
        <BindingDialog
          open
          spec={specWith()}
          existingName={null}
          existingAliases={[]}
          directory="/work/api"
          npmRegistry=""
          isPrimary={false}
          showPrimarySwitch={false}
          onClose={() => {}}
        />
      </I18nProvider>,
    );
  });
  await act(async () => { buttonWithText('Test connection').click(); });
  await waitFor(() => release !== undefined);
  await act(async () => { setNativeValue(inputWithPlaceholder('db-internal.local'), 'changed.local'); });
  await act(async () => { release?.(); await Promise.resolve(); });
  await act(async () => { await Promise.resolve(); });
  expect(document.body.textContent).not.toContain('OK-STALE');
});

test('enabling a shared database re-enables the action after a rejection and reports the choice', async () => {
  const errorSpy = spyOn(toast, 'error').mockImplementation(() => 'toast');
  const modes: string[] = [];
  let attempts = 0;
  let closed = 0;
  let failFirst = true;
  try {
    await act(async () => {
      root.render(
        <I18nProvider>
          <EnableSharedBindingDialog
            definition={definitionOf()}
            onClose={() => { closed += 1; }}
            onConfirm={async (mode) => {
              modes.push(mode);
              attempts += 1;
              if (failFirst) {
                failFirst = false;
                throw new Error('MCP rejected');
              }
              return attempts > 2;
            }}
          />
        </I18nProvider>,
      );
    });
    expect(buttonWithText('Read-only').getAttribute('aria-pressed')).toBe('true');
    await act(async () => { buttonWithText('Read/write').click(); });
    expect(buttonWithText('Read/write').getAttribute('aria-pressed')).toBe('true');

    const confirm = buttonWithText('Enable');
    await act(async () => { confirm.click(); });
    await waitFor(() => attempts === 1 && !confirm.disabled);
    expect(closed).toBe(0);
    expect(errorSpy).toHaveBeenCalled();

    await act(async () => { buttonWithText('Enable').click(); });
    await waitFor(() => attempts === 2 && !buttonWithText('Enable').disabled);
    expect(closed).toBe(0);
    expect(modes).toEqual(['readwrite', 'readwrite']);

    await act(async () => { buttonWithText('Enable').click(); });
    await waitFor(() => closed === 1);
  } finally {
    errorSpy.mockRestore();
  }
});

test('removing a shared pointer asks for confirmation and stays open on failure', async () => {
  let removed = 0;
  let result: boolean | undefined = false;
  await act(async () => {
    root.render(
      <I18nProvider>
        <SharedPointerDialog
          server={pointerServer()}
          definition={definitionOf()}
          stale={false}
          misconfigured={false}
          onClose={() => {}}
          onSwitchMode={() => {}}
          onReload={() => {}}
          onFixPointer={() => {}}
          onToggleEnabled={() => {}}
          onEditShared={() => {}}
          onRemove={() => {
            removed += 1;
            return result;
          }}
        />
      </I18nProvider>,
    );
  });
  expect(document.body.textContent).toContain('old-db.local:5432');
  await act(async () => { buttonWithText('Remove from project').click(); });
  expect(document.body.textContent).toContain('Remove shared binding?');
  expect(removed).toBe(0);

  const confirmButtons = Array.from(document.querySelectorAll('button'))
    .filter((entry) => entry.textContent?.trim() === 'Remove from project');
  expect(confirmButtons.length).toBeGreaterThanOrEqual(2);
  const lastConfirm = confirmButtons.at(-1);
  expect(lastConfirm).toBeInstanceOf(HTMLButtonElement);
  await act(async () => { if (lastConfirm instanceof HTMLButtonElement) lastConfirm.click(); });
  await waitFor(() => removed === 1);
  expect(document.body.textContent).toContain('Remove shared binding?');

  result = true;
  const retry = Array.from(document.querySelectorAll('button'))
    .filter((entry) => entry.textContent?.trim() === 'Remove from project')
    .at(-1);
  expect(retry).toBeInstanceOf(HTMLButtonElement);
  await act(async () => { if (retry instanceof HTMLButtonElement) retry.click(); });
  await waitFor(() => removed === 2);
  expect(document.body.textContent).not.toContain('Remove shared binding?');
});
