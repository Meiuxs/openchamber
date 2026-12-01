import { describe, expect, test } from 'bun:test';

import { databaseViewOfSlug } from './databaseView';

describe('database settings view', () => {
  test('maps the project and shared slugs', () => {
    expect(databaseViewOfSlug('databases')).toBe('project');
    expect(databaseViewOfSlug('shared-databases')).toBe('shared');
  });
});
