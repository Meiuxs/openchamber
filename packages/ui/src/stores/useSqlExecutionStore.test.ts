import { beforeEach, describe, expect, test } from 'bun:test';

import { useSqlExecutionStore } from './useSqlExecutionStore';

beforeEach(() => {
  useSqlExecutionStore.setState({ byKey: {} });
});

describe('useSqlExecutionStore', () => {
  test('tracks a run until its result arrives', () => {
    useSqlExecutionStore.getState().setRun('ses_1:msg_1:abc');
    expect(useSqlExecutionStore.getState().byKey['ses_1:msg_1:abc']?.status).toBe('running');

    const result = { ok: true as const, statements: [], messages: [] };
    const binding = { entryName: 'dbhub-orders', alias: 'orders', readonly: true };
    useSqlExecutionStore.getState().setResult('ses_1:msg_1:abc', result, binding);
    expect(useSqlExecutionStore.getState().byKey['ses_1:msg_1:abc']).toEqual({ status: 'done', result, binding });
  });

  test('keys do not overwrite each other', () => {
    useSqlExecutionStore.getState().setRun('a');
    useSqlExecutionStore.getState().setRun('b');

    expect(Object.keys(useSqlExecutionStore.getState().byKey).sort()).toEqual(['a', 'b']);
  });

  test('clear removes one key', () => {
    useSqlExecutionStore.getState().setRun('a');
    useSqlExecutionStore.getState().setRun('b');

    useSqlExecutionStore.getState().clear('a');

    const byKey = useSqlExecutionStore.getState().byKey;
    expect(Object.keys(byKey)).toEqual(['b']);
    expect(byKey.b?.status).toBe('running');
  });
});
