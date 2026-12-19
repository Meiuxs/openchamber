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

  test('a scope change keeps the tab and clears the run no longer in view', () => {
    const store = useUIStore.getState();
    store.openAutomationWorkbench({ scope: '__all__', tab: 'history' });

    store.setAutomationWorkbenchScope('p2');

    expect(memory().tab).toBe('history');
    expect(useUIStore.getState().gitlabRunsPageProjectId).toBe('p2');
  });

  test('opening another project does not carry the previous project run', () => {
    const store = useUIStore.getState();
    store.openAutomationWorkbench({ scope: 'p1', selectedKey: 'run-1' });
    store.closeAutomationWorkbench({ clearMemory: false });

    store.openAutomationWorkbench({ scope: 'p2' });

    expect(useUIStore.getState().gitlabRunsPageProjectId).toBe('p2');
    expect(memory().selectedKey).toBeNull();
  });

  test('opening the workbench closes the other full-page surfaces', () => {
    useUIStore.getState().setArchivePageOpen(true);

    useUIStore.getState().openAutomationWorkbench();

    expect(useUIStore.getState().isArchivePageOpen).toBe(false);
    expect(useUIStore.getState().gitlabRunsPageProjectId).toBe('__all__');
  });

  test('switching to another main surface clears the GitLab runs page', () => {
    const store = useUIStore.getState();
    store.openAutomationWorkbench({ scope: 'p1' });
    expect(useUIStore.getState().gitlabRunsPageProjectId).toBe('p1');

    store.setWorktreesPageProjectId('p2');
    expect(useUIStore.getState().worktreesPageProjectId).toBe('p2');
    expect(useUIStore.getState().gitlabRunsPageProjectId).toBeNull();

    store.openAutomationWorkbench({ scope: 'p2' });
    store.setSpacesPageProjectId('p3');
    expect(useUIStore.getState().spacesPageProjectId).toBe('p3');
    expect(useUIStore.getState().gitlabRunsPageProjectId).toBeNull();

    store.openAutomationWorkbench({ scope: 'p3' });
    store.setOpenGuestPage('guest-1');
    expect(useUIStore.getState().openGuestPageId).toBe('guest-1');
    expect(useUIStore.getState().gitlabRunsPageProjectId).toBeNull();
  });
});
