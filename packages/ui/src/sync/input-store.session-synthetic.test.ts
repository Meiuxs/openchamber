import { beforeEach, describe, expect, test } from 'bun:test';

import { useInputStore } from './input-store';

beforeEach(() => {
  useInputStore.setState({
    sessionSyntheticParts: new Map(),
    pendingSyntheticParts: null,
    pinnedSyntheticParts: new Map(),
  });
});

describe('input-store per-session synthetic parts', () => {
  test('a part stays with the session that appended it', () => {
    useInputStore.getState().appendSessionSyntheticPart('ses_1', { text: 'sql result one' });
    useInputStore.getState().appendSessionSyntheticPart('ses_2', { text: 'sql result two' });

    expect(useInputStore.getState().consumeSessionSyntheticParts('ses_1')).toEqual([{ text: 'sql result one' }]);
    expect(useInputStore.getState().consumeSessionSyntheticParts('ses_2')).toEqual([{ text: 'sql result two' }]);
  });

  test('consume returns null for a session without parts and clears its own', () => {
    useInputStore.getState().appendSessionSyntheticPart('ses_1', { text: 'first' });
    useInputStore.getState().appendSessionSyntheticPart('ses_1', { text: 'second' });

    expect(useInputStore.getState().consumeSessionSyntheticParts('ses_1')).toEqual([
      { text: 'first' },
      { text: 'second' },
    ]);
    expect(useInputStore.getState().consumeSessionSyntheticParts('ses_1')).toBeNull();
  });

  test('restore puts parts back in front of anything appended meanwhile', () => {
    useInputStore.getState().appendSessionSyntheticPart('ses_1', { text: 'consumed' });
    const consumed = useInputStore.getState().consumeSessionSyntheticParts('ses_1');
    useInputStore.getState().appendSessionSyntheticPart('ses_1', { text: 'appended later' });

    useInputStore.getState().restoreSessionSyntheticParts('ses_1', consumed ?? []);

    expect(useInputStore.getState().consumeSessionSyntheticParts('ses_1')).toEqual([
      { text: 'consumed' },
      { text: 'appended later' },
    ]);
  });

  test('the existing pending and pinned slots are untouched', () => {
    useInputStore.getState().setPendingSyntheticParts([{ text: 'pending' }]);
    useInputStore.getState().setPendingSyntheticParts([{ text: 'pinned' }], 'ses_1');
    useInputStore.getState().appendSessionSyntheticPart('ses_1', { text: 'session' });

    expect(useInputStore.getState().consumePendingSyntheticParts()).toEqual([{ text: 'pending' }]);
    expect(useInputStore.getState().consumePendingSyntheticParts('ses_1')).toEqual([{ text: 'pinned' }]);
    expect(useInputStore.getState().sessionSyntheticParts.get('ses_1')).toEqual([{ text: 'session' }]);
  });
});
