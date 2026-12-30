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
const { useProjectsStore } = await import('@/stores/useProjectsStore');
const { emptySpec } = await import('./bindingSpec');
type DbBindingSpec = import('@/lib/db-bindings/dsn').DbBindingSpec;
type DbBindingView = import('@/lib/db-bindings/dsn').DbBindingView;
type DbSharedView = import('@/lib/db-bindings/dsn').DbSharedView;

const originalFetch = globalThis.fetch;
const initialProjects = useProjectsStore.getState();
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
  browser.close();
});

const bindingView = (changes: Partial<DbBindingView> = {}): DbBindingView => ({
  id: 'bnd_orders',
  alias: 'orders',
  engine: 'postgresql',
  host: 'old-db.local',
  port: '5432',
  database: 'shop',
  username: 'svc',
  sslMode: '',
  readonly: true,
  dbhubVersion: '2.2.0',
  maxRows: null,
  queryTimeout: 60,
  ssh: null,
  hasPassword: true,
  hasSshPassword: false,
  hasSshPassphrase: false,
  sharedSlug: null,
  disabled: false,
  status: 'ready',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...changes,
});

const specWith = (changes: Partial<DbBindingSpec> = {}): DbBindingSpec => ({
  ...emptySpec(),
  id: 'bnd_orders',
  alias: 'orders',
  engine: 'postgresql',
  host: 'old-db.local',
  port: '5432',
  database: 'shop',
  username: 'svc',
  password: '',
  hasPassword: true,
  ...changes,
});

const definitionOf = (changes: Partial<DbSharedView> = {}): DbSharedView => ({
  slug: 'orders',
  alias: 'orders',
  engine: 'postgresql',
  host: 'old-db.local',
  port: '5432',
  database: 'shop',
  username: 'svc',
  sslMode: '',
  readonly: true,
  maxRows: null,
  queryTimeout: 60,
  ssh: null,
  hasPassword: true,
  hasSshPassword: false,
  hasSshPassphrase: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...changes,
});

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
            spec={specWith({ id: null, hasPassword: true })}
            existingId={null}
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

    expect(buttonWithText('Test connection').disabled).toBe(true);
    await act(async () => { buttonWithText('Save shared database').click(); });
    await waitFor(() => calls.length === 1);
    expect(calls[0]?.projectIds).toEqual(['path_a']);
    expect(calls[0]?.distribute).toBe(true);
    expect(closed).toBe(0);
    expect(errorSpy).toHaveBeenCalled();
    expect(buttonWithText('Save shared database').disabled).toBe(false);

    shouldFail = false;
    await act(async () => { buttonWithText('Save shared database').click(); });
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
          existingId={null}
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

test('sqlite hides host, port, username, password and SSL and shows the file path field', async () => {
  await act(async () => {
    root.render(
      <I18nProvider>
        <BindingDialog
          open
          spec={{ ...emptySpec() }}
          existingId={null}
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
  await act(async () => { buttonWithText('SQLite').click(); });
  expect(document.querySelector('input[placeholder="db-internal.local"]')).toBeNull();
  expect(document.querySelector('input[placeholder="svc_agent"]')).toBeNull();
  expect(document.body.textContent).toContain('Database file');
  expect(document.body.textContent).not.toContain('SSL mode');
});

test('an existing binding form leaves the password blank and sends a PUT without it', async () => {
  const calls: Array<{ url: string; method: string; body: Record<string, unknown>; headers: Headers }> = [];
  // SAFETY: the test fetch implements the request init fields and response shape the dialog reads.
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: JSON.parse(String(init?.body ?? 'null')) as Record<string, unknown>,
      headers: new Headers(init?.headers),
    });
    if (init?.method === 'PUT') return Response.json({ ok: true, binding: bindingView() });
    if (url.includes('/api/db/v2/state')) {
      return Response.json({ ok: true, bindings: [bindingView()], primaryId: null, sharedBySlug: {}, sharedProblems: [] });
    }
    return Response.json({ ok: true });
  }) as typeof fetch;
  const errorSpy = spyOn(toast, 'error').mockImplementation(() => 'toast');
  const successSpy = spyOn(toast, 'success').mockImplementation(() => 'toast');
  let closed = 0;
  try {
    await act(async () => {
      root.render(
        <I18nProvider>
          <BindingDialog
            open
            spec={specWith()}
            existingId="bnd_orders"
            existingAliases={['orders', 'other']}
            directory="/work/api"
            npmRegistry=""
            isPrimary={false}
            showPrimarySwitch={false}
            onClose={() => { closed += 1; }}
          />
        </I18nProvider>,
      );
    });
    const password = document.querySelector<HTMLInputElement>('input[placeholder="unchanged"]');
    expect(password?.value).toBe('');
    await act(async () => { setNativeValue(inputWithPlaceholder('db-internal.local'), 'new-db.local'); });
    await act(async () => { buttonWithText('Save binding').click(); });
    await waitFor(() => closed === 1);

    const put = calls.find((call) => call.method === 'PUT' && call.url.startsWith('/api/db/v2/bindings/'));
    expect(put?.url).toBe('/api/db/v2/bindings/bnd_orders');
    expect(put?.headers.get('x-opencode-directory')).toBe('/work/api');
    expect(put?.body).toMatchObject({ alias: 'orders', host: 'new-db.local', readonly: true, dbhubVersion: '2.2.0' });
    expect('password' in (put?.body ?? {})).toBe(false);
    expect(errorSpy).not.toHaveBeenCalled();
    expect(successSpy).toHaveBeenCalled();
  } finally {
    errorSpy.mockRestore();
    successSpy.mockRestore();
  }
});

test('a local save failure keeps the dialog open and reports the server error', async () => {
  const calls: Array<{ url: string; method: string; body: string }> = [];
  // SAFETY: the test fetch returns the error shape the dialog reads.
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('/api/db/')) calls.push({ url, method: init?.method ?? 'GET', body: String(init?.body ?? '') });
    return Response.json({ ok: false, error: 'update denied' }, { status: 400 });
  }) as typeof fetch;
  const errorSpy = spyOn(toast, 'error').mockImplementation(() => 'toast');
  const successSpy = spyOn(toast, 'success').mockImplementation(() => 'toast');
  let closed = 0;
  try {
    await act(async () => {
      root.render(
        <I18nProvider>
          <BindingDialog
            open
            spec={specWith()}
            existingId="bnd_orders"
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
    expect(closed).toBe(0);
    expect(errorSpy.mock.calls[0]?.[1]?.description).toBe('update denied');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('/api/db/v2/bindings/bnd_orders');
    expect(successSpy).not.toHaveBeenCalled();
  } finally {
    errorSpy.mockRestore();
    successSpy.mockRestore();
  }
});

test('a test probe response that arrives after the draft changed is ignored', async () => {
  let release: (() => void) | undefined;
  const probeCalls: Array<{ url: string; headers: Headers }> = [];
  // SAFETY: the test fetch returns valid Response objects for the dialog's v2 probe.
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('/api/db/')) probeCalls.push({ url, headers: new Headers(init?.headers) });
    if (url.includes('/api/db/v2/bindings/bnd_orders/probe')) {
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
          existingId="bnd_orders"
          existingAliases={['orders']}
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
  expect(probeCalls[0]?.url).toBe('/api/db/v2/bindings/bnd_orders/probe');
  expect(probeCalls[0]?.headers.get('x-opencode-directory')).toBe('/work/api');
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
    expect(document.body.textContent).not.toContain('Read-write access lets sessions');
    await act(async () => { buttonWithText('Read/write').click(); });
    expect(buttonWithText('Read/write').getAttribute('aria-pressed')).toBe('true');
    expect(document.body.textContent).toContain('Read-write access lets sessions in this project modify data in this database.');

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
          binding={bindingView({ id: 'bnd_orders', alias: 'orders', sharedSlug: 'orders' })}
          definition={definitionOf()}
          onClose={() => {}}
          onSwitchMode={() => {}}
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

const switchByLabel = (label: string): HTMLElement => {
  const element = document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
  if (!element) throw new Error(`Missing switch: ${label}`);
  return element;
};

test('SSH key fields show the default path placeholder and keep existing secrets blank', async () => {
  const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
  // SAFETY: the test fetch returns the response shapes the dialog reads.
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    calls.push({ method: init?.method ?? 'GET', body: JSON.parse(String(init?.body ?? 'null')) as Record<string, unknown> });
    if (init?.method === 'PUT') return Response.json({ ok: true, binding: bindingView() });
    return Response.json({ ok: true });
  }) as typeof fetch;
  const errorSpy = spyOn(toast, 'error').mockImplementation(() => 'toast');
  const successSpy = spyOn(toast, 'success').mockImplementation(() => 'toast');
  let closed = 0;
  try {
    await act(async () => {
      root.render(
        <I18nProvider>
          <BindingDialog
            open
            spec={specWith({
              ssh: { host: 'jump.local', port: 22, user: 'ops', auth: 'key', keyPath: '' },
              hasSshPassword: true,
              hasSshPassphrase: true,
            })}
            existingId="bnd_orders"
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
    expect(inputWithPlaceholder('~/.ssh/id_ed25519').value).toBe('');
    expect(document.querySelectorAll('input[placeholder="unchanged"]').length).toBe(2);
    expect(document.body.textContent).not.toContain('SSH password');
    expect(document.body.textContent).toContain('Key passphrase');
    await act(async () => { buttonWithText('Save binding').click(); });
    await waitFor(() => closed === 1);
    const put = calls.find((call) => call.method === 'PUT');
    expect(put?.body.ssh).toEqual({
      host: 'jump.local',
      port: 22,
      user: 'ops',
      auth: 'key',
      keyPath: '~/.ssh/id_ed25519',
    });
    expect(Object.keys((put?.body.ssh ?? {}) as Record<string, unknown>)).not.toContain('passphrase');
    expect(errorSpy).not.toHaveBeenCalled();
  } finally {
    errorSpy.mockRestore();
    successSpy.mockRestore();
  }
});

test('SSH password auth shows the SSH secret field and hides the key passphrase', async () => {
  await act(async () => {
    root.render(
      <I18nProvider>
        <BindingDialog
          open
          spec={specWith({
            ssh: { host: 'jump.local', port: 22, user: 'ops', auth: 'password' },
            hasSshPassword: true,
          })}
          existingId="bnd_orders"
          existingAliases={['orders']}
          directory="/work/api"
          npmRegistry=""
          isPrimary={false}
          showPrimarySwitch={false}
          onClose={() => {}}
        />
      </I18nProvider>,
    );
  });
  expect(document.body.textContent).toContain('SSH password');
  expect(document.body.textContent).not.toContain('Key passphrase');
  expect(document.querySelectorAll('input[placeholder="unchanged"]').length).toBe(2);
});

test('disabling SSH in the dialog sends ssh null and SQLite hides the SSH section', async () => {
  const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
  // SAFETY: the test fetch returns the response shapes the dialog reads.
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    calls.push({ method: init?.method ?? 'GET', body: JSON.parse(String(init?.body ?? 'null')) as Record<string, unknown> });
    if (init?.method === 'PUT') return Response.json({ ok: true, binding: bindingView() });
    return Response.json({ ok: true });
  }) as typeof fetch;
  const successSpy = spyOn(toast, 'success').mockImplementation(() => 'toast');
  let closed = 0;
  try {
    await act(async () => {
      root.render(
        <I18nProvider>
          <BindingDialog
            open
            spec={specWith({ ssh: { host: 'jump.local', port: 22, user: 'ops', auth: 'key' } })}
            existingId="bnd_orders"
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
    await act(async () => { switchByLabel('Connect through an SSH tunnel').dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(document.querySelector('input[placeholder="jump.example.com"]')).toBeNull();
    await act(async () => { buttonWithText('Save binding').click(); });
    await waitFor(() => closed === 1);
    expect(calls.find((call) => call.method === 'PUT')?.body.ssh).toBeNull();
  } finally {
    successSpy.mockRestore();
  }
});

test('SQLite hides the SSH tunnel section', async () => {
  await act(async () => {
    root.render(
      <I18nProvider>
        <BindingDialog
          open
          spec={{ ...emptySpec() }}
          existingId={null}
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
  expect(document.body.textContent).toContain('SSH tunnel');
  await act(async () => { buttonWithText('SQLite').click(); });
  expect(document.body.textContent).not.toContain('SSH tunnel');
  expect(document.body.textContent).not.toContain('Connect through an SSH tunnel');
});

test('Test SSH tunnel probes the saved binding and shows layer and boundary text', async () => {
  const urls: string[] = [];
  // SAFETY: the test fetch returns the response shape the dialog reads.
  globalThis.fetch = (async (input: string | URL | Request) => {
    urls.push(String(input));
    return Response.json({
      ok: true,
      detail: 'tunnel reaches target',
      layer: 'db',
      checks: [{ name: 'tcp', ok: true }],
    });
  }) as typeof fetch;
  await act(async () => {
    root.render(
      <I18nProvider>
        <BindingDialog
          open
          spec={specWith({ ssh: { host: 'jump.local', port: 22, user: 'ops', auth: 'key' } })}
          existingId="bnd_orders"
          existingAliases={['orders']}
          directory="/work/api"
          npmRegistry=""
          isPrimary={false}
          showPrimarySwitch={false}
          onClose={() => {}}
        />
      </I18nProvider>,
    );
  });
  await act(async () => { buttonWithText('Test SSH tunnel').click(); });
  await waitFor(() => document.body.textContent?.includes('tunnel reaches target') === true);
  expect(urls.filter((url) => url.startsWith('/api/db/'))).toEqual(['/api/db/v2/bindings/bnd_orders/ssh-probe']);
  expect(document.body.textContent).toContain('SSH tunnel OK');
  expect(document.body.textContent).toContain('Database layer');
  expect(document.body.textContent).toContain('it does not prove a full database session');
});

test('shared mode SSH test uses the shared route and reports the SSH layer on failure', async () => {
  const urls: string[] = [];
  // SAFETY: the test fetch returns the response shape the dialog reads.
  globalThis.fetch = (async (input: string | URL | Request) => {
    urls.push(String(input));
    return Response.json({
      ok: false,
      kind: 'connection',
      error: 'handshake failed',
      layer: 'ssh',
      checks: [{ name: 'tcp', ok: true }],
    }, { status: 400 });
  }) as typeof fetch;
  await act(async () => {
    root.render(
      <I18nProvider>
        <BindingDialog
          open
          mode="shared"
          spec={specWith({ id: null, ssh: { host: 'jump.local', port: 22, user: 'ops', auth: 'key' } })}
          existingId="orders"
          existingAliases={['orders']}
          directory={null}
          npmRegistry=""
          isPrimary={false}
          showPrimarySwitch={false}
          onClose={() => {}}
        />
      </I18nProvider>,
    );
  });
  expect(document.body.textContent).toContain('SSH tunnel');
  await act(async () => { buttonWithText('Test SSH tunnel').click(); });
  await waitFor(() => document.body.textContent?.includes('handshake failed') === true);
  expect(urls.filter((url) => url.startsWith('/api/db/'))).toEqual(['/api/db/v2/shared/orders/ssh-probe']);
  expect(document.body.textContent).toContain('SSH tunnel layer');
  expect(document.body.textContent).toContain('it does not prove a full database session');
});

test('switching to an engine without verify-ca support clears the incompatible SSL mode', async () => {
  const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
  // SAFETY: the test fetch returns the response shape the dialog reads.
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    calls.push({ method: init?.method ?? 'GET', body: JSON.parse(String(init?.body ?? 'null')) as Record<string, unknown> });
    if (init?.method === 'PUT') return Response.json({ ok: true, binding: bindingView({ engine: 'sqlserver', sslMode: '' }) });
    return Response.json({ ok: true });
  }) as typeof fetch;
  const successSpy = spyOn(toast, 'success').mockImplementation(() => 'toast');
  let closed = 0;
  try {
    await act(async () => {
      root.render(
        <I18nProvider>
          <BindingDialog
            open
            spec={specWith({ sslMode: 'verify-ca' })}
            existingId="bnd_orders"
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
    await act(async () => { buttonWithText('SQL Server').click(); });
    await act(async () => { buttonWithText('Save binding').click(); });
    await waitFor(() => closed === 1);
    const put = calls.find((call) => call.method === 'PUT');
    expect(put?.body.engine).toBe('sqlserver');
    expect(put?.body.sslMode).toBe('');
  } finally {
    successSpy.mockRestore();
  }
});

test('a SQLite shared pointer shows the database path once and omits the host row', async () => {
  await act(async () => {
    root.render(
      <I18nProvider>
        <SharedPointerDialog
          binding={bindingView({
            engine: 'sqlite',
            host: '',
            port: '',
            database: '/data/orders.db',
            sharedSlug: 'orders',
          })}
          definition={definitionOf({ engine: 'sqlite', host: '', port: '', database: '/data/orders.db' })}
          onClose={() => {}}
          onSwitchMode={() => {}}
          onEditShared={() => {}}
          onRemove={() => true}
        />
      </I18nProvider>,
    );
  });
  expect(document.body.textContent).not.toContain('Host');
  expect(document.body.textContent).toContain('Database file');
  expect(document.body.textContent?.split('/data/orders.db').length).toBe(2);
});

test('an unsaved binding asks to save before testing the SSH tunnel', async () => {
  await act(async () => {
    root.render(
      <I18nProvider>
        <BindingDialog
          open
          spec={specWith({ id: null, ssh: { host: 'jump.local', port: 22, user: 'ops', auth: 'key' } })}
          existingId={null}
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
  expect(document.body.textContent).toContain('Save the binding first, then test the SSH tunnel.');
  expect(buttonWithText('Test SSH tunnel').disabled).toBe(true);
});
