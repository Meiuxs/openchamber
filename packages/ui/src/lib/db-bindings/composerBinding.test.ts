import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import type { SharedDbDefinition } from './dsn';
import { useDbBindingStore } from '@/stores/useDbBindingStore';
import { useDbSharedStore } from '@/stores/useDbSharedStore';
import { useMcpConfigStore, type McpServerWithScope } from '@/stores/useMcpConfigStore';

import { announceDbBindingNote, dbBindingNoteForSend } from './composerBinding';

const DIRECTORY = '/work/api';

const definition: SharedDbDefinition = {
  alias: 'orders',
  engine: 'mysql',
  host: 'db.local',
  port: '3306',
  database: 'orders',
  username: 'u',
  password: 'p',
  sslMode: '',
  version: 1,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-03T09:30:00.000Z',
  readonlyConfigPath: '/data/orders.readonly.toml',
  readwriteConfigPath: '/data/orders.readwrite.toml',
};

const sharedPointer = (): McpServerWithScope => ({
  name: 'dbhub-orders',
  type: 'local',
  command: ['npx', '-y', '@bytebase/dbhub@latest', '--config', definition.readonlyConfigPath, '--transport', 'stdio'],
  environment: {
    OPENCHAMBER_DB_SHARED: 'orders',
    OPENCHAMBER_DB_READONLY: '1',
    OPENCHAMBER_DB_REVISION: definition.updatedAt,
  },
  disabled: false,
  scope: 'project',
});

// SAFETY: the test translator returns the template the binding prompt lookup expects.
const t = ((key: string) => (
  key === 'settings.db.prompt.binding' ? '{name} {entry} {target} {mode}' : key
)) as Parameters<typeof dbBindingNoteForSend>[0]['t'];
const originalEnsureLoaded = useDbSharedStore.getState().ensureLoaded;
const originalLoadMcpConfigs = useMcpConfigStore.getState().loadMcpConfigs;

beforeEach(() => {
  useDbBindingStore.setState({
    primaryByDirectory: {},
    selectionBySession: {},
    announcedBySession: {},
  });
  useDbSharedStore.setState({
    definitionsBySlug: {},
    problems: [],
    loaded: false,
    loading: false,
    error: null,
    ensureLoaded: originalEnsureLoaded,
  });
  useMcpConfigStore.setState({
    serversByDirectory: {},
    loadMcpConfigs: originalLoadMcpConfigs,
  });
});

afterEach(() => {
  useDbSharedStore.setState({ ensureLoaded: originalEnsureLoaded });
  useMcpConfigStore.setState({ loadMcpConfigs: originalLoadMcpConfigs });
});

describe('composer database binding note', () => {
  test('starts loading shared definitions and project MCP config, and resolves the note once they are loaded', async () => {
    let sharedLoaded = false;
    let mcpLoaded = false;
    useDbSharedStore.setState({
      ensureLoaded: async () => {
        await Promise.resolve();
        sharedLoaded = true;
        useDbSharedStore.setState({ definitionsBySlug: { orders: definition }, loaded: true });
        return true;
      },
    });
    useMcpConfigStore.setState({
      loadMcpConfigs: async (options) => {
        expect(options?.directory).toBe(DIRECTORY);
        mcpLoaded = true;
        useMcpConfigStore.setState({ serversByDirectory: { [DIRECTORY]: [sharedPointer()] } });
        return true;
      },
    });

    const first = await dbBindingNoteForSend({ directory: DIRECTORY, sessionId: 'ses_1', isBtwActive: false, t });
    expect(first).toBeNull();
    await Promise.resolve();
    expect(sharedLoaded).toBe(true);
    expect(mcpLoaded).toBe(true);

    const note = await dbBindingNoteForSend({ directory: DIRECTORY, sessionId: 'ses_1', isBtwActive: false, t });
    expect(note?.text).toContain('orders');
    expect(note?.text).toContain('dbhub-orders');
    expect(note?.text).toContain('db.local:3306/orders');
  });

  test('still resolves the note when loading shared definitions fails', async () => {
    useDbSharedStore.setState({
      ensureLoaded: async () => { throw new Error('offline'); },
    });
    useMcpConfigStore.setState({
      serversByDirectory: {
        [DIRECTORY]: [{
          name: 'dbhub-local',
          type: 'local',
          command: ['npx', '-y', '@bytebase/dbhub@latest', '--config', '/work/api/.opencode/dbhub/dbhub-local.toml', '--transport', 'stdio'],
          environment: { DSN: 'mysql://u:p@localhost:3306/local' },
          disabled: false,
          scope: 'project',
        }],
      },
    });

    const note = await dbBindingNoteForSend({ directory: DIRECTORY, sessionId: 'ses_1', isBtwActive: false, t });
    expect(note?.text).toContain('local');
  });

  test('records the announcement on the actual session and skips btw sessions', async () => {
    useDbSharedStore.setState({
      definitionsBySlug: { orders: definition },
      loaded: true,
      ensureLoaded: async () => true,
    });
    useMcpConfigStore.setState({ serversByDirectory: { [DIRECTORY]: [sharedPointer()] } });
    useDbBindingStore.setState({ selectionBySession: { ses_2: 'dbhub-orders' } });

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
