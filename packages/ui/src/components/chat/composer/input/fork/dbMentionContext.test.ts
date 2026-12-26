import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import type { DbBindingView } from '@/lib/db-bindings/dsn';
import { emptyDbDirectoryState, useDbBindingStore } from '@/stores/useDbBindingStore';

import {
  announceDbMentionNote,
  dbMentionNoteForSend,
  resetDbMentionAnnouncementsForTests,
} from './dbMentionContext';

const DIRECTORY = '/work/api';

const binding = (overrides: Partial<DbBindingView> = {}): DbBindingView => ({
  id: 'dbh_orders',
  alias: 'Orders',
  engine: 'postgresql',
  host: 'db.orders.local',
  port: '5432',
  database: 'orders',
  username: 'orders_user',
  sslMode: 'require',
  readonly: true,
  dbhubVersion: '2.2.0',
  maxRows: null,
  queryTimeout: 60,
  ssh: { host: 'bastion.internal', port: 22, user: 'ops', auth: 'key', keyPath: '/home/ops/.ssh/secret_key' },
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

const originalEnsureState = useDbBindingStore.getState().ensureState;
const originalLoadState = useDbBindingStore.getState().loadState;

beforeEach(() => {
  resetDbMentionAnnouncementsForTests();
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

describe('database mention synthetic context on send', () => {
  test('lists each unique referenced source with handles and no secrets or paths', async () => {
    useDbBindingStore.setState({
      stateByDirectory: {
        [DIRECTORY]: {
          ...emptyDbDirectoryState,
          bindings: [
            binding(),
            binding({
              id: 'dbh_local',
              alias: 'Local SQLite',
              engine: 'sqlite',
              host: '',
              port: '',
              database: '/home/alice/private/shop.db',
              ssh: null,
              readonly: false,
              username: 'root',
            }),
          ],
        },
      },
    });

    const note = await dbMentionNoteForSend({
      directory: DIRECTORY,
      sessionId: 'ses_context',
      text: 'Compare @db:dbh_orders with @db:dbh_local, then recheck @db:dbh_orders.',
      isBtwActive: false,
    });

    expect(note?.handles).toEqual(['dbh_orders', 'dbh_local']);
    expect(note?.text).toContain('@db:dbh_orders');
    expect(note?.text).toContain('alias Orders');
    expect(note?.text).toContain('endpoint db.orders.local:5432/orders');
    expect(note?.text).toContain('mode Read-only');
    expect(note?.text).toContain('@db:dbh_local');
    expect(note?.text).toContain('endpoint shop.db');
    expect(note?.text).toContain('mode Read/write');
    expect(note?.text).toContain('dbhub_execute_sql');
    expect(note?.text).toContain('dbhub_search_objects');
    expect(note?.text).not.toContain('orders_user');
    expect(note?.text).not.toContain('/home/alice');
    expect(note?.text).not.toContain('secret_key');
    expect(note?.text).not.toContain('bastion.internal');
  });

  test('announces once per session for unchanged references and again when refs change', async () => {
    useDbBindingStore.setState({
      stateByDirectory: {
        [DIRECTORY]: {
          ...emptyDbDirectoryState,
          bindings: [
            binding(),
            binding({ id: 'dbh_sales', alias: 'Sales', database: 'sales', host: 'db.sales.local' }),
          ],
        },
      },
    });

    const first = await dbMentionNoteForSend({
      directory: DIRECTORY,
      sessionId: 'ses_dedupe',
      text: 'Query @db:dbh_orders',
      isBtwActive: false,
    });
    expect(first).not.toBeNull();
    announceDbMentionNote(first, 'ses_dedupe');

    const unchanged = await dbMentionNoteForSend({
      directory: DIRECTORY,
      sessionId: 'ses_dedupe',
      text: 'Query @db:dbh_orders again',
      isBtwActive: false,
    });
    expect(unchanged).toBeNull();

    const changed = await dbMentionNoteForSend({
      directory: DIRECTORY,
      sessionId: 'ses_dedupe',
      text: 'Query @db:dbh_orders then @db:dbh_sales',
      isBtwActive: false,
    });
    expect(changed?.handles).toEqual(['dbh_orders', 'dbh_sales']);
    expect(changed?.text).toContain('@db:dbh_sales');
    announceDbMentionNote(changed, 'ses_dedupe');

    const otherSession = await dbMentionNoteForSend({
      directory: DIRECTORY,
      sessionId: 'ses_other',
      text: 'Query @db:dbh_orders',
      isBtwActive: false,
    });
    expect(otherSession).not.toBeNull();
  });

  test('marks removed bindings unavailable and skips btw plus messages without references', async () => {
    useDbBindingStore.setState({
      stateByDirectory: {
        [DIRECTORY]: { ...emptyDbDirectoryState, bindings: [] },
      },
    });

    const note = await dbMentionNoteForSend({
      directory: DIRECTORY,
      sessionId: 'ses_missing',
      text: 'Use @db:dbh_removed.',
      isBtwActive: false,
    });
    expect(note?.text).toContain('- @db:dbh_removed: unavailable in this project');

    expect(await dbMentionNoteForSend({
      directory: DIRECTORY,
      sessionId: 'ses_btw',
      text: 'Use @db:dbh_removed.',
      isBtwActive: true,
    })).toBeNull();
    expect(await dbMentionNoteForSend({
      directory: DIRECTORY,
      sessionId: 'ses_plain',
      text: 'No database reference here.',
      isBtwActive: false,
    })).toBeNull();
  });

  test('loads project state once when the popup send has not been primed yet', async () => {
    let ensureCalls = 0;
    useDbBindingStore.setState({
      ensureState: async (directory) => {
        ensureCalls += 1;
        expect(directory).toBe(DIRECTORY);
        useDbBindingStore.setState({
          stateByDirectory: {
            [DIRECTORY]: { ...emptyDbDirectoryState, bindings: [binding()] },
          },
        });
        return true;
      },
    });

    const note = await dbMentionNoteForSend({
      directory: DIRECTORY,
      sessionId: 'ses_load',
      text: 'Use @db:dbh_orders',
      isBtwActive: false,
    });
    expect(ensureCalls).toBe(1);
    expect(note?.text).toContain('alias Orders');
  });
});
