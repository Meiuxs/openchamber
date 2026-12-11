import { describe, expect, test } from 'bun:test';

import type { RepositoryIssueReference } from '@/lib/api/types';
import { acmeTrackerDescriptor, linearLikeTrackerDescriptor } from '@/lib/trackers/descriptor.fixture';

import {
    DEFAULT_TRACKER_FILTER, normalizedTrackerFilter, trackerSavedFilterOptions,
} from './referencePickerItems';
import { itemWithDirectory, repositorySelection } from './fork/repositoryScope';

const issue = (number: number, owner = 'acme', repo = 'app'): RepositoryIssueReference => ({
    kind: 'issue', provider: 'github', number, title: `#${number}`,
    url: `https://github.com/${owner}/${repo}/issues/${number}`, state: 'open',
    body: '', bodyTruncated: false, createdAt: null, updatedAt: null, author: null,
    labels: [], commentCount: 0, sourceRepo: { owner, repo, source: 'origin' },
});
const item = { source: 'repository' as const, reference: issue(7) };

describe('reference selection directory', () => {
    test('stamps the folder the item was listed in', () => {
        expect(itemWithDirectory(item, '/work/a')).toMatchObject({ directory: '/work/a' });
    });

    test('keeps a directory already carried by the item', () => {
        const listed = { ...item, directory: '/work/a' };
        expect(itemWithDirectory(listed, '/work/b')).toBe(listed);
        expect(repositorySelection(listed, false, '/work/b')).toMatchObject({ directory: '/work/a' });
    });

    test('selection falls back to the given directory', () => {
        expect(repositorySelection(item, true, '/work/a')).toMatchObject({ directory: '/work/a', includeDiff: true });
    });

    test('no directory stays undefined', () => {
        const selection = repositorySelection(item, false, null);
        expect(selection.source === 'repository' ? selection.directory : 'tracker').toBeUndefined();
    });
});

const saved = [{ id: 'f-1', name: 'My queue' }, { id: 'f-2', name: 'Reported by me' }];

describe('the tracker filter', () => {
  test('keeps a saved filter only while the tracker declares the capability and still lists that filter', () => {
    const withSaved = linearLikeTrackerDescriptor({ capabilities: { ...linearLikeTrackerDescriptor().capabilities, filters: { people: true, priority: true, saved: true } } });
    expect(normalizedTrackerFilter({ ...DEFAULT_TRACKER_FILTER, saved: 'f-1' }, withSaved, saved).saved).toBe('f-1');
    expect(normalizedTrackerFilter({ ...DEFAULT_TRACKER_FILTER, saved: 'gone' }, withSaved, saved).saved).toBe('');
    expect(normalizedTrackerFilter({ ...DEFAULT_TRACKER_FILTER, saved: 'f-1' }, linearLikeTrackerDescriptor(), saved).saved).toBe('');
  });

  test('keeps the remembered filter until the provider list has answered', () => {
    const withSaved = linearLikeTrackerDescriptor({ capabilities: { ...linearLikeTrackerDescriptor().capabilities, filters: { people: true, priority: true, saved: true } } });
    expect(normalizedTrackerFilter({ ...DEFAULT_TRACKER_FILTER, saved: 'f-1' }, withSaved, [], false).saved).toBe('f-1');
    expect(normalizedTrackerFilter({ ...DEFAULT_TRACKER_FILTER, saved: 'f-1' }, withSaved, [], true).saved).toBe('');
    expect(normalizedTrackerFilter({ ...DEFAULT_TRACKER_FILTER, saved: 'f-1' }, linearLikeTrackerDescriptor(), [], false).saved).toBe('');
  });

  test('drops a filter the descriptor no longer offers', () => {
    const plain = acmeTrackerDescriptor();
    expect(normalizedTrackerFilter({ state: 'started', people: 'me', priority: 'high', feature: null, saved: 'f-1' }, plain, saved)).toEqual(DEFAULT_TRACKER_FILTER);

    const withSaved = linearLikeTrackerDescriptor({ capabilities: { ...linearLikeTrackerDescriptor().capabilities, filters: { people: true, priority: true, saved: true } } });
    expect(normalizedTrackerFilter({ state: 'started', people: 'me', priority: 'high', feature: null, saved: 'f-1' }, withSaved, saved)).toEqual({
      state: 'open', people: 'me', priority: 'high', feature: null, saved: 'f-1',
    });
  });

  test('offers the saved filters after the choice that clears them', () => {
    expect(trackerSavedFilterOptions(saved, 'All')).toEqual([
      { value: '', label: 'All' },
      { value: 'f-1', label: 'My queue' },
      { value: 'f-2', label: 'Reported by me' },
    ]);
    expect(trackerSavedFilterOptions([], 'All')).toEqual([{ value: '', label: 'All' }]);
  });
});
