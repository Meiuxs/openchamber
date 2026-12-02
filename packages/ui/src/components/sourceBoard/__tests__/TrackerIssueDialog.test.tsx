// The dialog's own contract, against the same transport seam the mutations
// tests stub: a create submit posts the create route and finishes through
// `onDone`, a failed submit keeps every field and says so, and an edit submit
// posts the edit route for the item it opened with.
import React, { act } from 'react';
import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { Root } from 'react-dom/client';

// React DOM probes for a document when it is first imported; the globals have
// to exist before that import, so it happens below, not at the top.
const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser, document: browser.document, navigator: browser.navigator, localStorage: browser.localStorage,
  Element: browser.Element, HTMLElement: browser.HTMLElement, Node: browser.Node,
  HTMLInputElement: browser.HTMLInputElement, HTMLTextAreaElement: browser.HTMLTextAreaElement,
  Event: browser.Event, CustomEvent: browser.CustomEvent, KeyboardEvent: browser.KeyboardEvent, MouseEvent: browser.MouseEvent,
  MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver,
  getComputedStyle: browser.getComputedStyle.bind(browser), requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser), IS_REACT_ACT_ENVIRONMENT: true,
});
// Nothing here talks to the network; the mocked runtime-fetch answers below.
globalThis.fetch = Object.assign(() => new Promise<Response>(() => {}), globalThis.fetch);

const { createRoot } = await import('react-dom/client');

type RecordedRequest = { path: string; init: RequestInit };
const requests: RecordedRequest[] = [];
let nextResponse: Response;

// Only the request path is stubbed; the rest of the transport (header helpers,
// the bypass wrapper) keeps the real implementation.
const actualRuntimeFetch = await import('@/lib/runtime-fetch');
mock.module('@/lib/runtime-fetch', () => ({
  ...actualRuntimeFetch,
  runtimeFetch: async (path: string, init: RequestInit = {}) => {
    // Other modules (settings bootstrap) may reach for config over the same
    // transport while the dialog's submit is in flight; only the tracker's own
    // calls are this test's subject.
    if (path.startsWith('/api/tracker/')) requests.push({ path, init });
    return nextResponse;
  },
  addRuntimeProxyHeaders: (_url: string, headers: Headers) => headers,
}));

// Base UI's dialog and select need a live browser; the dialog test only needs
// the tree these components wrap, so they render as their plain parts.
const passthrough = ({ children }: React.PropsWithChildren) => <div>{children}</div>;
const actualDialog = await import('@/components/ui/dialog');
mock.module('@/components/ui/dialog', () => ({
  ...actualDialog,
  Dialog: ({ children, open }: React.PropsWithChildren<{ open: boolean }>) => open ? <>{children}</> : null,
  DialogContent: passthrough,
  DialogHeader: passthrough,
  DialogTitle: passthrough,
  DialogDescription: passthrough,
  DialogFooter: passthrough,
}));
const actualSelect = await import('@/components/ui/select');
mock.module('@/components/ui/select', () => ({
  ...actualSelect,
  Select: passthrough,
  SelectTrigger: passthrough,
  SelectValue: () => null,
  SelectContent: () => null,
  SelectItem: () => null,
}));
mock.module('@/components/ui/textarea', () => ({
  Textarea: (props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea {...props} />,
}));
const actualSettingsSection = await import('@/components/sections/shared/SettingsSection');
mock.module('@/components/sections/shared/SettingsSection', () => ({
  ...actualSettingsSection,
  SettingsStackedField: ({ label, children }: React.PropsWithChildren<{ label?: React.ReactNode }>) => (
    <label><span>{label}</span>{children}</label>
  ),
}));
mock.module('@/components/icon/Icon', () => ({ Icon: () => null }));

// What the tracker offers, as the registry answers it. Nothing here renders a
// popup, so the capabilities are all a test needs to switch a field on.
const LOCAL_CAPABILITIES = {
  multipleAccounts: false, stateUpdate: true, children: false, labels: true, priority: true,
  feature: false, blockers: false, filters: { people: false, priority: false },
  projectMapping: true, sessionComments: false, hostAccess: false,
  externalUrl: false, translatedStates: true, containersAreProjects: true, delete: true,
};
let capabilities = LOCAL_CAPABILITIES;
mock.module('@/lib/trackers/registry', () => ({
  useTrackerDescriptor: () => ({ capabilities }),
}));

const { TrackerIssueDialog } = await import('../TrackerIssueDialog');
const { I18nProvider } = await import('@/lib/i18n');

const CONTAINERS = [
  { id: 'proj-1', name: 'alpha' },
  { id: 'proj-2', name: 'beta' },
];

const ITEM = {
  id: 'LOCAL-1', identifier: 'LOCAL-1', title: 'New issue', provider: 'local', url: '', state: null, description: null,
  // The tracker read a write answers with carries the grouping it just wrote.
  feature: null,
};

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  requests.length = 0;
  capabilities = LOCAL_CAPABILITIES;
  nextResponse = Response.json({ connected: true, item: ITEM });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const renderDialog = async (props: Partial<React.ComponentProps<typeof TrackerIssueDialog>> = {}) => {
  await act(async () => {
    root.render(
      <I18nProvider>
        <TrackerIssueDialog
          provider="local"
          mode="create"
          containers={CONTAINERS}
          onDone={() => undefined}
          onClose={() => undefined}
          {...props}
        />
      </I18nProvider>,
    );
  });
};

const setValue = async (element: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(
    element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,
    'value',
  )?.set;
  if (!setter) throw new Error('Missing input value setter');
  await act(async () => {
    setter.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

const buttonOf = (text: string) => {
  const button = [...host.querySelectorAll('button')].find((node) => node.textContent === text);
  if (!button) throw new Error(`Missing ${text} button`);
  return button;
};

const clickButton = async (text: string) => {
  await act(async () => { buttonOf(text).click(); });
  // The submit's mocked round trip (fetch, then response.json()) crosses
  // several microtask hops before its state lands.
  await act(async () => {
    for (let tick = 0; tick < 8; tick += 1) await Promise.resolve();
  });
};

describe('TrackerIssueDialog', () => {
  test('a create submit posts the create route with the form and finishes through onDone', async () => {
    const done: unknown[] = [];
    let closed = false;
    await renderDialog({ onDone: (item) => done.push(item), onClose: () => { closed = true; } });

    const createButton = [...host.querySelectorAll('button')].find((node) => node.textContent === 'Create issue');
    expect(createButton?.disabled).toBe(true);
    expect(host.textContent).toContain('Project');

    await setValue(host.querySelectorAll('input')[0], '  New issue  ');
    await setValue(host.querySelectorAll('textarea')[0], 'Body text');
    await setValue(host.querySelectorAll('input')[1], 'bug, ui ');
    await clickButton('Create issue');

    expect(requests).toHaveLength(1);
    expect(requests[0].path).toBe('/api/tracker/local/items/create');
    expect(requests[0].init.method).toBe('POST');
    expect(JSON.parse(String(requests[0].init.body))).toEqual({
      containerId: 'proj-1',
      title: 'New issue',
      description: 'Body text',
      priority: 'low',
      labels: ['bug', 'ui'],
    });
    expect(done).toEqual([ITEM]);
    expect(closed).toBe(true);
  });

  test('a failed create submit reports the failure and keeps the fields', async () => {
    nextResponse = Response.json({ error: 'containerId is required' }, { status: 400 });
    const done: unknown[] = [];
    let closed = false;
    await renderDialog({ onDone: (item) => done.push(item), onClose: () => { closed = true; } });

    await setValue(host.querySelectorAll('input')[0], 'Kept title');
    await clickButton('Create issue');

    expect(host.textContent).toContain('Creating the issue failed.');
    // SAFETY: the dialog's first field is the title input, so index 0 is one.
    expect((host.querySelectorAll('input')[0] as HTMLInputElement).value).toBe('Kept title');
    expect(done).toEqual([]);
    expect(closed).toBe(false);
  });

  test('a tracker with the grouping field sends it, and no form sends a blocker list', async () => {
    capabilities = { ...LOCAL_CAPABILITIES, feature: true, blockers: true };
    await renderDialog();

    // The blockers are edited on the item itself, where the issues that could
    // block it are there to pick; the form has no field for them.
    expect(host.textContent).toContain('Grouping');
    expect(host.textContent).not.toContain('Blocked by');

    await setValue(host.querySelectorAll('input')[0], 'Grouped issue');
    await clickButton('Create issue');

    const posted = JSON.parse(String(requests[0].init.body));
    expect(posted).toEqual({
      containerId: 'proj-1',
      title: 'Grouped issue',
      description: null,
      priority: 'low',
      labels: [],
      feature: null,
    });
    expect(posted.blockedBy).toBeUndefined();
  });

  test('an edit submit posts the edit route with the item id and the form', async () => {
    const done: unknown[] = [];
    await renderDialog({
      mode: 'edit',
      initial: {
        ...ITEM, title: 'Old title', description: 'Old body', priority: 'high',
        // The project the item lives in: a number repeats in every project.
        container: { id: 'proj-1', key: null, name: 'alpha' },
        labels: [{ id: 'l1', name: 'bug', color: null }, { id: 'l2', name: 'ui', color: null }],
      },
      onDone: (item) => done.push(item),
    });

    // SAFETY: the dialog's first field is the title input, so index 0 is one.
    const title = host.querySelectorAll('input')[0] as HTMLInputElement;
    expect(title.value).toBe('Old title');
    await setValue(title, 'Renamed');
    await clickButton('Edit issue');

    expect(requests).toHaveLength(1);
    expect(requests[0].path).toBe('/api/tracker/local/items/edit');
    expect(JSON.parse(String(requests[0].init.body))).toEqual({
      id: 'LOCAL-1',
      // The number alone would reach whichever project holds it first.
      containerId: 'proj-1',
      title: 'Renamed',
      description: 'Old body',
      priority: 'high',
      labels: ['bug', 'ui'],
    });
    expect(done).toEqual([ITEM]);
  });

  test('an edit submit for a legacy item with no priority defaults to low', async () => {
    const done: unknown[] = [];
    await renderDialog({
      mode: 'edit',
      initial: {
        ...ITEM,
        title: 'Legacy unprioritized',
        description: 'Old body',
        priority: 'none',
        container: { id: 'proj-1', key: null, name: 'alpha' },
      },
      onDone: (item) => done.push(item),
    });

    await clickButton('Edit issue');

    expect(requests).toHaveLength(1);
    expect(requests[0].path).toBe('/api/tracker/local/items/edit');
    expect(JSON.parse(String(requests[0].init.body))).toMatchObject({
      id: 'LOCAL-1',
      priority: 'low',
    });
  });

  test('an edit delete asks once more, then deletes the item in its project', async () => {
    const deleted: string[] = [];
    let closed = false;
    nextResponse = Response.json({ connected: true, removed: true });
    await renderDialog({
      mode: 'edit',
      initial: { ...ITEM, container: { id: 'proj-2', key: null, name: 'beta' } },
      onDeleted: (identifier) => deleted.push(identifier),
      onClose: () => { closed = true; },
    });

    await clickButton('Delete issue');
    // The first click only arms it: nothing was sent, and the item is still
    // there. Saving is held back too, so the two writes cannot race a slip.
    expect(requests).toHaveLength(0);
    expect(deleted).toEqual([]);
    expect(closed).toBe(false);
    expect(buttonOf('Edit issue').hasAttribute('disabled')).toBe(true);

    await clickButton('Delete permanently');
    expect(requests).toHaveLength(1);
    // Named in the query with its container: the number repeats per project.
    expect(requests[0].path).toBe('/api/tracker/local/items?id=LOCAL-1&containerId=proj-2');
    expect(requests[0].init.method).toBe('DELETE');
    expect(deleted).toEqual(['LOCAL-1']);
    expect(closed).toBe(true);
  });

  test('a failed delete says so, and stays open with the item', async () => {
    let closed = false;
    nextResponse = Response.json({ error: 'Unknown local issue: LOCAL-1' }, { status: 400 });
    await renderDialog({
      mode: 'edit',
      initial: { ...ITEM, container: { id: 'proj-1', key: null, name: 'alpha' } },
      onClose: () => { closed = true; },
    });

    await clickButton('Delete issue');
    await clickButton('Delete permanently');

    expect(host.textContent).toContain('Deleting the issue failed.');
    expect(closed).toBe(false);
    // Back to one click, so a retry arms the delete again instead of firing it.
    expect(host.textContent).toContain('Delete issue');
  });

  test('a tracker without the delete capability offers no delete', async () => {
    capabilities = { ...LOCAL_CAPABILITIES, delete: false };
    await renderDialog({
      mode: 'edit',
      initial: { ...ITEM, container: { id: 'proj-1', key: null, name: 'alpha' } },
    });

    expect(host.textContent).not.toContain('Delete issue');
  });
});
