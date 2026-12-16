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
  Event: browser.Event,
  FocusEvent: browser.FocusEvent,
  CustomEvent: browser.CustomEvent,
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
const { SharedScopeField } = await import('./SharedScopeField');
const { useProjectsStore } = await import('@/stores/useProjectsStore');

const initialProjectsStore = useProjectsStore.getState();
useProjectsStore.setState({
  projects: [
    { id: 'path_a', path: 'D:/work/api', label: 'Team API' },
    { id: 'path_b', path: 'D:/work/billing' },
  ],
  activeProjectId: 'path_a',
});

const container = document.createElement('div');
document.body.appendChild(container);
const root = createRoot(container);

afterEach(async () => {
  await act(async () => root.render(null));
});
afterAll(async () => {
  await act(async () => root.unmount());
  useProjectsStore.setState(initialProjectsStore, true);
  browser.close();
});

const textButton = (label: string): HTMLButtonElement => {
  const button = Array.from(container.querySelectorAll('button'))
    .find((entry) => entry.textContent?.trim() === label);
  if (!button) throw new Error(`Missing button: ${label}`);
  return button as HTMLButtonElement;
};

const checkboxes = (): HTMLButtonElement[] =>
  Array.from(container.querySelectorAll<HTMLButtonElement>('[role="checkbox"]'));

const searchInput = (): HTMLInputElement => {
  const input = container.querySelector<HTMLInputElement>('input[type="search"], input[placeholder="Search projects"]');
  if (!input) throw new Error('Missing project search input');
  return input;
};

const renderField = async (props: {
  mode?: 'projects' | 'all';
  selected?: string[];
  defaultProjectId?: string | null;
}) => {
  const changes: string[][] = [];
  const modes: string[] = [];
  const Harness = () => {
    const [mode, setMode] = React.useState<'projects' | 'all'>(props.mode ?? 'projects');
    const [selected, setSelected] = React.useState<string[]>(props.selected ?? []);
    return (
      <SharedScopeField
        mode={mode}
        onModeChange={(next) => { modes.push(next); setMode(next); }}
        selected={selected}
        onSelectedChange={(next) => { changes.push(next); setSelected(next); }}
        defaultProjectId={props.defaultProjectId ?? null}
      />
    );
  };
  await act(async () => {
    root.render(
      <I18nProvider>
        <Harness />
      </I18nProvider>,
    );
  });
  return { changes, modes };
};

test('lists projects and toggles a selection from the row', async () => {
  const { changes } = await renderField({});
  expect(container.textContent).toContain('Team API');
  expect(container.textContent).toContain('billing');
  expect(checkboxes()).toHaveLength(2);

  await act(async () => checkboxes()[0]?.click());
  expect(changes.at(-1)).toEqual(['path_a']);
});

test('filters projects by name and path', async () => {
  await renderField({});
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (!setValue) throw new Error('Missing native input setter');
  await act(async () => {
    setValue.call(searchInput(), 'billing');
    searchInput().dispatchEvent(new Event('input', { bubbles: true }));
  });

  expect(container.textContent).not.toContain('Team API');
  expect(container.textContent).toContain('billing');
  expect(checkboxes()).toHaveLength(1);
});

test('selects and clears the visible projects', async () => {
  const { changes } = await renderField({ selected: ['path_a', 'path_b'] });
  await act(async () => textButton('Clear').click());
  expect(changes.at(-1)).toEqual([]);

  await act(async () => textButton('Select all').click());
  expect(changes.at(-1)).toEqual(['path_a', 'path_b']);
});

test('lets the user drop selected projects that no longer exist', async () => {
  const { changes } = await renderField({ selected: ['path_a', 'path_gone'] });
  expect(container.textContent).toContain('Some selected projects no longer exist.');

  await act(async () => textButton('Remove them').click());
  expect(changes.at(-1)).toEqual(['path_a']);
});

test('prefills the default project when the project list is chosen', async () => {
  const { changes, modes } = await renderField({ selected: [], defaultProjectId: 'path_b' });
  await act(async () => textButton('All projects').click());
  expect(modes.at(-1)).toBe('all');

  await act(async () => textButton('Selected projects').click());
  expect(modes.at(-1)).toBe('projects');
  expect(changes.at(-1)).toEqual(['path_b']);
});
