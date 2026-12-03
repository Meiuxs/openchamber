import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { useUIStore } from '@/stores/useUIStore';

const memory = () => useUIStore.getState().automationWorkbenchMemory;
let initial: ReturnType<typeof useUIStore.getState>;

beforeEach(() => {
  initial = useUIStore.getState();
});

afterEach(() => {
  useUIStore.setState(initial);
});

describe('automation workbench store', () => {
  test('starts with no remembered scope and the workbench tab', () => {
    expect(memory()).toEqual({
      tab: 'workbench',
      selectedKey: null,
      scrollTop: 0,
      lastScope: null,
      lastProjectId: null,
      removedSessionIds: [],
    });
  });

  test('opens on all projects when nothing was remembered', () => {
    useUIStore.getState().openAutomationWorkbench();

    expect(useUIStore.getState().gitlabRunsPageProjectId).toBe('__all__');
    expect(memory().lastScope).toBe('__all__');
    expect(memory().lastProjectId).toBeNull();
  });

  test('remembers the project scope and the run the person was reading', () => {
    const store = useUIStore.getState();
    store.openAutomationWorkbench();
    store.setAutomationWorkbenchScope('p1');
    store.setAutomationWorkbenchMemory({ selectedKey: 'run-1' });

    expect(memory().lastScope).toBe('p1');
    expect(memory().lastProjectId).toBe('p1');
    expect(memory().selectedKey).toBe('run-1');

    store.closeAutomationWorkbench({ clearMemory: false });
    expect(useUIStore.getState().gitlabRunsPageProjectId).toBeNull();
    expect(memory().lastScope).toBe('p1');

    store.openAutomationWorkbench();
    expect(useUIStore.getState().gitlabRunsPageProjectId).toBe('p1');
    expect(memory().selectedKey).toBe('run-1');
  });

  test('an explicit selection overrides the remembered one', () => {
    const store = useUIStore.getState();
    store.openAutomationWorkbench();
    store.setAutomationWorkbenchMemory({ selectedKey: 'run-1' });
    store.closeAutomationWorkbench({ clearMemory: false });

    store.openAutomationWorkbench({ scope: 'p2', selectedKey: 'run-9' });

    expect(useUIStore.getState().gitlabRunsPageProjectId).toBe('p2');
    expect(memory().selectedKey).toBe('run-9');
    expect(memory().lastProjectId).toBe('p2');
  });

  test('closing for good forgets the scope and the selection', () => {
    const store = useUIStore.getState();
    store.openAutomationWorkbench({ scope: 'p1', selectedKey: 'run-1' });
    store.closeAutomationWorkbench();

    expect(useUIStore.getState().gitlabRunsPageProjectId).toBeNull();
    expect(memory().lastScope).toBeNull();
    expect(memory().selectedKey).toBeNull();

    store.openAutomationWorkbench();
    expect(useUIStore.getState().gitlabRunsPageProjectId).toBe('__all__');
    expect(memory().selectedKey).toBeNull();
  });

  test('closing a page that is not open does not forget anything', () => {
    const store = useUIStore.getState();
    store.openAutomationWorkbench({ scope: 'p1', selectedKey: 'run-1' });
    store.closeAutomationWorkbench({ clearMemory: false });

    store.closeAutomationWorkbench();

    expect(memory().lastScope).toBe('p1');
    expect(memory().selectedKey).toBe('run-1');
  });

  test('changing the scope clears the selection and keeps the tab', () => {
    const store = useUIStore.getState();
    store.openAutomationWorkbench({ scope: 'p1', selectedKey: 'run-1' });
    store.setAutomationWorkbenchMemory({ tab: 'history' });

    store.setAutomationWorkbenchScope('p2');

    expect(useUIStore.getState().gitlabRunsPageProjectId).toBe('p2');
    expect(memory()).toMatchObject({ tab: 'history', selectedKey: null, lastScope: 'p2', lastProjectId: 'p2' });
  });

  test('opens the sessions archive globally without forgetting the project', () => {
    const store = useUIStore.getState();
    store.openAutomationWorkbench({ scope: 'p1', selectedKey: 'run-1' });
    store.closeAutomationWorkbench({ clearMemory: false });

    store.openAutomationWorkbench({ scope: '__all__', tab: 'sessions', rememberScope: false });

    expect(useUIStore.getState().gitlabRunsPageProjectId).toBe('__all__');
    expect(memory()).toMatchObject({ tab: 'sessions', lastScope: 'p1', lastProjectId: 'p1' });

    // The runs entry still lands where the person was working.
    store.openAutomationWorkbench({ tab: 'workbench' });
    expect(useUIStore.getState().gitlabRunsPageProjectId).toBe('p1');
    expect(memory().tab).toBe('workbench');
  });

  test('a project scope cannot keep the sessions tab, which reads the whole ledger', () => {
    const store = useUIStore.getState();
    store.openAutomationWorkbench({ scope: '__all__', tab: 'sessions', rememberScope: false });

    store.setAutomationWorkbenchScope('p2');

    expect(memory().tab).toBe('workbench');
    expect(useUIStore.getState().gitlabRunsPageProjectId).toBe('p2');
  });

  test('opening the workbench closes the other full-page surfaces', () => {
    useUIStore.getState().setArchivePageOpen(true);

    useUIStore.getState().openAutomationWorkbench();

    expect(useUIStore.getState().isArchivePageOpen).toBe(false);
    expect(useUIStore.getState().gitlabRunsPageProjectId).toBe('__all__');
  });
});
