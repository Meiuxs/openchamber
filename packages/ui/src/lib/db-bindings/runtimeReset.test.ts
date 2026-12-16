import { beforeEach, describe, expect, test } from 'bun:test';

import { useDbBindingStore } from '@/stores/useDbBindingStore';
import { useDbHealthStore } from '@/stores/useDbHealthStore';
import { useDbSharedStore } from '@/stores/useDbSharedStore';
import { useSqlExecutionStore } from '@/stores/useSqlExecutionStore';
import { useInputStore } from '@/sync/input-store';
import type { SyntheticContextPart } from '@/sync/input-store';

import { cleanupDeletedDbSessionState } from './sessionCleanup';
import { resetDbRuntimeStateForRuntimeSwitch } from './runtimeReset';

const part = (text: string): SyntheticContextPart => ({ text, synthetic: true });

beforeEach(() => {
  useDbBindingStore.setState({
    primaryByDirectory: { '/work/api': 'dbhub-orders' },
    selectionBySession: { ses_1: 'dbhub-orders', ses_2: 'dbhub-archive' },
    announcedBySession: { ses_1: 'dbhub-orders', ses_2: 'dbhub-archive' },
  });
  // SAFETY: the cleanup tests inspect only the cleared keys, not the definition body.
  useDbSharedStore.setState({
    definitionsBySlug: { orders: { alias: 'orders' } as never },
    problems: [{ alias: 'bad', kind: 'json', error: 'broken' }],
    loaded: true,
    loading: false,
    error: null,
  });
  useDbHealthStore.setState({
    byKey: {
      '/work/api::dbhub-orders': { ok: true, at: 1, source: 'probe' },
      '::shared:orders': { ok: true, at: 1, source: 'probe' },
    },
    probing: { '/work/api::dbhub-orders': true },
  });
  useSqlExecutionStore.setState({
    byKey: {
      'ses_1:m1:dbhub-orders:ro:abc': { status: 'running', startedAt: 1 },
      'ses_2:m1:dbhub-orders:ro:abc': { status: 'running', startedAt: 1 },
    },
  });
  useInputStore.setState({
    pendingSyntheticParts: [part('pending')],
    pinnedSyntheticParts: new Map([['ses_1', [part('pinned')]]]),
    sessionSyntheticParts: new Map([['ses_1', [part('session 1')]], ['ses_2', [part('session 2')]]]),
  });
});

describe('database runtime state cleanup', () => {
  test('a runtime switch clears every database store and session synthetic part', () => {
    resetDbRuntimeStateForRuntimeSwitch();

    expect(useDbBindingStore.getState()).toMatchObject({
      primaryByDirectory: {},
      selectionBySession: {},
      announcedBySession: {},
    });
    expect(useDbSharedStore.getState()).toMatchObject({
      definitionsBySlug: {},
      problems: [],
      loaded: false,
      loading: false,
      error: null,
    });
    expect(useDbHealthStore.getState()).toMatchObject({ byKey: {}, probing: {} });
    expect(useSqlExecutionStore.getState().byKey).toEqual({});
    expect(useInputStore.getState().pendingSyntheticParts).toBeNull();
    expect(useInputStore.getState().pinnedSyntheticParts.size).toBe(0);
    expect(useInputStore.getState().sessionSyntheticParts.size).toBe(0);
  });

  test('deleting a session clears only that session state', () => {
    cleanupDeletedDbSessionState('ses_1');

    const bindings = useDbBindingStore.getState();
    expect(bindings.selectionBySession.ses_1).toBeUndefined();
    expect(bindings.announcedBySession.ses_1).toBeUndefined();
    expect(bindings.selectionBySession.ses_2).toBe('dbhub-archive');
    expect(Object.keys(useSqlExecutionStore.getState().byKey)).toEqual(['ses_2:m1:dbhub-orders:ro:abc']);
    expect(useInputStore.getState().sessionSyntheticParts.has('ses_1')).toBe(false);
    expect(useInputStore.getState().pinnedSyntheticParts.has('ses_1')).toBe(false);
    expect(useInputStore.getState().sessionSyntheticParts.has('ses_2')).toBe(true);
    expect(useDbHealthStore.getState().byKey['/work/api::dbhub-orders']).toBeDefined();
  });
});
