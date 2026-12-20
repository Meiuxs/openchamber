import { describe, expect, test } from 'bun:test';

import { findCodeGraphStatus, isCodeGraphStatusEventForDirectory, sameCodeGraphDirectory } from './pathKey';
import type { CodeGraphStatus } from './types';
import { useCodeGraphStore } from '@/stores/useCodeGraphStore';

const statusOf = (directory: string): CodeGraphStatus => ({
  directory,
  resolution: { kind: 'empty', base: directory, eligible: true },
  phase: 'idle',
  decision: null,
  error: null,
});

describe('CodeGraph directory keys', () => {
  test('treat mixed slash styles and Windows drive-letter case as the same directory', () => {
    expect(sameCodeGraphDirectory('D:\\Work\\App', 'd:/work/app')).toBe(true);
    expect(sameCodeGraphDirectory('/repo/app/', '/repo/app')).toBe(true);
    expect(sameCodeGraphDirectory('/repo/App', '/repo/app')).toBe(false);
  });

  test('finds cached status stored under the server canonical Windows path', () => {
    const state = useCodeGraphStore.getState();
    state.applyStatus(statusOf('D:\\Work\\Project'));

    const found = findCodeGraphStatus(useCodeGraphStore.getState().statusByDirectory, 'd:/work/project/');

    expect(found?.directory).toBe('D:\\Work\\Project');
  });

  test('matches status events across slash styles', () => {
    expect(isCodeGraphStatusEventForDirectory(
      { type: 'codegraph-status', directory: 'D:\\Work\\Project' },
      'D:/Work/Project',
    )).toBe(true);
    expect(isCodeGraphStatusEventForDirectory(
      { type: 'codegraph-runtime', directory: 'D:\\Work\\Project' },
      'D:/Work/Project',
    )).toBe(false);
    expect(isCodeGraphStatusEventForDirectory(
      { type: 'codegraph-status', directory: 'D:\\Work\\Other' },
      'D:/Work/Project',
    )).toBe(false);
  });
});
