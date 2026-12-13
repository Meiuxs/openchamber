import { beforeEach, describe, expect, test } from 'bun:test';

import {
  markProjectSourceUpdated,
  refreshProjectStatus,
  useProjectRefreshStore,
} from './projectRefresh';

const reset = () => {
  useProjectRefreshStore.setState({ tokens: {}, updatedAt: {} });
};

beforeEach(reset);

describe('project refresh bookkeeping', () => {
  test('bumps one directory token per refresh', () => {
    refreshProjectStatus('/repo/refresh-a');
    refreshProjectStatus('/repo/refresh-a');
    refreshProjectStatus('/repo/refresh-b');
    expect(useProjectRefreshStore.getState().tokens).toEqual({
      '/repo/refresh-a': 2,
      '/repo/refresh-b': 1,
    });
  });

  test('records the last update of each source separately', () => {
    markProjectSourceUpdated('/repo/refresh-c', 'commits');
    markProjectSourceUpdated('/repo/refresh-c', 'comparison');
    const updatedAt = useProjectRefreshStore.getState().updatedAt['/repo/refresh-c'];
    expect(Number.isFinite(updatedAt?.commits)).toBe(true);
    expect(Number.isFinite(updatedAt?.comparison)).toBe(true);
    expect(updatedAt?.changeRequest).toBeUndefined();
  });

  test('ignores an unknown directory', () => {
    refreshProjectStatus(null);
    markProjectSourceUpdated(null, 'commits');
    expect(useProjectRefreshStore.getState()).toMatchObject({ tokens: {}, updatedAt: {} });
  });
});
