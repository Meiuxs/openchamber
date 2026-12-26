import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import type { DbBindingView } from './dsn';
import { useDbBindingStore, emptyDbDirectoryState } from '@/stores/useDbBindingStore';

import { announceDbBindingNote, dbBindingNoteForSend } from './composerBinding';

const DIRECTORY = '/work/api';

const binding = (overrides: Partial<DbBindingView> = {}): DbBindingView => ({
  id: 'bnd_orders',
  alias: 'orders',
  engine: 'mysql',
  host: 'db.local',
  port: '3306',
  database: 'orders',
  username: 'u',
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
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-03T09:30:00.000Z',
  ...overrides,
});

// SAFETY: the test translator returns the templates the binding prompt lookup expects.
const translations: Record<string, string> = {
  'settings.db.prompt.binding': '{name} {entry} {target} {mode}',
  'settings.db.grid.readonly': '只读',
  'settings.db.grid.readwrite': '读写',
};
const t = ((key: string) => translations[key] ?? key) as Parameters<typeof dbBindingNoteForSend>[0]['t'];

const originalEnsureState = useDbBindingStore.getState().ensureState;
const originalLoadState = useDbBindingStore.getState().loadState;

beforeEach(() => {
  useDbBindingStore.setState({
    stateByDirectory: {},
    primaryByDirectory: {},
    selectionBySession: {},
    announcedBySession: {},
    ensureState: originalEnsureState,
    loadState: originalLoadState,
  });
});

afterEach(() => {
  useDbBindingStore.setState({
    ensureState: originalEnsureState,
    loadState: originalLoadState,
  });
});

describe('composer database binding note', () => {
  test('prefetches project state and resolves the note once loaded', async () => {
    let loaded = false;
    useDbBindingStore.setState({
      ensureState: async (directory) => {
        expect(directory).toBe(DIRECTORY);
        await Promise.resolve();
        loaded = true;
        useDbBindingStore.setState({
          stateByDirectory: {
            [DIRECTORY]: {
              ...emptyDbDirectoryState,
              bindings: [binding()],
              primaryId: 'bnd_orders',
            },
          },
        });
        return true;
      },
    });

    const first = await dbBindingNoteForSend({ directory: DIRECTORY, sessionId: 'ses_1', isBtwActive: false, t });
    expect(first).toBeNull();
    await Promise.resolve();
    expect(loaded).toBe(true);

    const note = await dbBindingNoteForSend({ directory: DIRECTORY, sessionId: 'ses_1', isBtwActive: false, t });
    expect(note?.text).toContain('orders');
    expect(note?.text).toContain('bnd_orders');
    expect(note?.text).toContain('db.local:3306/orders');
  });

  test('uses the primary and lets a session selection override it', async () => {
    useDbBindingStore.setState({
      stateByDirectory: {
        [DIRECTORY]: {
          ...emptyDbDirectoryState,
          bindings: [
            binding({ id: 'bnd_orders', alias: 'orders', host: 'db.orders' }),
            binding({ id: 'bnd_archive', alias: 'archive', host: 'db.archive', database: 'archive', readonly: false }),
          ],
          primaryId: 'bnd_orders',
        },
      },
      selectionBySession: { ses_2: 'bnd_archive' },
    });

    const primary = await dbBindingNoteForSend({ directory: DIRECTORY, sessionId: null, isBtwActive: false, t });
    expect(primary?.text).toBe('orders bnd_orders db.orders:3306/orders 只读');

    const selected = await dbBindingNoteForSend({ directory: DIRECTORY, sessionId: 'ses_2', isBtwActive: false, t });
    expect(selected?.text).toBe('archive bnd_archive db.archive:3306/archive 读写');
  });

  test('records the announcement on the actual session and skips btw sessions', async () => {
    useDbBindingStore.setState({
      stateByDirectory: {
        [DIRECTORY]: {
          ...emptyDbDirectoryState,
          bindings: [binding()],
          primaryId: 'bnd_orders',
        },
      },
      selectionBySession: { ses_2: 'bnd_orders' },
    });

    const note = await dbBindingNoteForSend({ directory: DIRECTORY, sessionId: null, isBtwActive: false, t });
    expect(note).not.toBeNull();
    announceDbBindingNote(note, 'ses_actual');
    expect(useDbBindingStore.getState().announcedBySession.ses_actual).toBe(note?.key);
    expect(useDbBindingStore.getState().announcedBySession.ses_2).toBeUndefined();

    const repeated = await dbBindingNoteForSend({ directory: DIRECTORY, sessionId: 'ses_actual', isBtwActive: false, t });
    expect(repeated).toBeNull();
    const btw = await dbBindingNoteForSend({ directory: DIRECTORY, sessionId: 'ses_actual', isBtwActive: true, t });
    expect(btw).toBeNull();
  });
});
