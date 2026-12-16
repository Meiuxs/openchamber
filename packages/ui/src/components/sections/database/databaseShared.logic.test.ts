import { describe, expect, test } from 'bun:test';

import type { ProjectEntry } from '@/lib/api/types';
import type { SharedDbDefinition } from '@/lib/db-bindings/dsn';
import type { McpServerWithScope } from '@/stores/useMcpConfigStore';

import {
  filterScopeProjects,
  initialSharedScope,
  isSharedPointerMisconfigured,
  isSharedPointerStale,
  missingScopeProjectIds,
  newDefinitionProjectIds,
  projectLabelOf,
  resolveScopeProjects,
  scopeCountKey,
  sharedDefinitionsToEnable,
  sharedScopePayload,
} from './databaseSharedLogic';

const project = (id: string, label?: string, path = `D:/work/${id}`): ProjectEntry => ({
  id,
  path,
  ...(label ? { label } : {}),
});

const definition = (alias: string, projectIds?: string[]): SharedDbDefinition => ({
  alias,
  engine: 'mysql',
  host: 'db.local',
  port: '3306',
  database: alias,
  username: 'u',
  password: 'p',
  sslMode: '',
  ...(projectIds ? { projectIds } : {}),
  version: 1,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T01:00:00.000Z',
  readonlyConfigPath: `/d/${alias}.readonly.toml`,
  readwriteConfigPath: `/d/${alias}.readwrite.toml`,
});

const pointer = (overrides: Record<string, unknown> = {}): McpServerWithScope => ({
  name: 'dbhub-a',
  type: 'local',
  command: ['npx', '-y', '@bytebase/dbhub', '--config', '/d/a.readonly.toml', '--transport', 'stdio'],
  environment: { OPENCHAMBER_DB_SHARED: 'a', OPENCHAMBER_DB_REVISION: '2026-12-01T01:00:00.000Z' },
  ...overrides,
} as unknown as McpServerWithScope);

describe('database shared logic', () => {
  test('lists definitions that have no project pointer yet', () => {
    const definitions = [definition('a'), definition('b')];
    expect(sharedDefinitionsToEnable(definitions, [], null)).toHaveLength(2);
    expect(sharedDefinitionsToEnable(definitions, [pointer()], null).map((entry) => entry.alias)).toEqual(['b']);
  });

  test('offers only the definitions whose scope includes the current project', () => {
    const definitions = [
      definition('everywhere'),
      definition('team', ['path_a', 'path_b']),
    ];
    expect(sharedDefinitionsToEnable(definitions, [], 'path_a').map((entry) => entry.alias))
      .toEqual(['everywhere', 'team']);
    expect(sharedDefinitionsToEnable(definitions, [], 'path_c').map((entry) => entry.alias))
      .toEqual(['everywhere']);
    expect(sharedDefinitionsToEnable(definitions, [], null).map((entry) => entry.alias))
      .toEqual(['everywhere']);
    expect(sharedDefinitionsToEnable(definitions, [
      pointer({ environment: { OPENCHAMBER_DB_SHARED: 'team' } }),
    ], 'path_a').map((entry) => entry.alias)).toEqual(['everywhere']);
  });

  test('sends no project list when every project may see the definition', () => {
    expect(sharedScopePayload(true, ['path_a'])).toBeUndefined();
    expect(sharedScopePayload(false, ['path_a', 'path_b'])).toEqual(['path_a', 'path_b']);
  });

  test('marks a pointer stale when its revision differs from the definition', () => {
    expect(isSharedPointerStale(pointer(), definition('a'))).toBe(false);
    expect(isSharedPointerStale(pointer({ environment: { OPENCHAMBER_DB_SHARED: 'a', OPENCHAMBER_DB_REVISION: 'old' } }), definition('a'))).toBe(true);
    expect(isSharedPointerStale(pointer({ environment: { OPENCHAMBER_DB_SHARED: 'a' } }), definition('a'))).toBe(true);
  });

  test('detects a pointer whose config path, mode, revision, or config file is wrong', () => {
    expect(isSharedPointerMisconfigured(pointer(), definition('a'))).toBe(false);
    expect(isSharedPointerMisconfigured(pointer({
      command: ['npx', '-y', '@bytebase/dbhub', '--config', '/old/a.readonly.toml'],
    }), definition('a'))).toBe(true);
    expect(isSharedPointerMisconfigured(pointer({ command: ['npx', '-y', '@bytebase/dbhub'] }), definition('a'))).toBe(true);
    expect(isSharedPointerMisconfigured(pointer({
      command: ['npx', '-y', '@bytebase/dbhub', '--config', '/d/a.readwrite.toml'],
      environment: { OPENCHAMBER_DB_SHARED: 'a', OPENCHAMBER_DB_REVISION: '2026-12-01T01:00:00.000Z', OPENCHAMBER_DB_READONLY: '1' },
    }), definition('a'))).toBe(true);
    expect(isSharedPointerMisconfigured(pointer({
      environment: { OPENCHAMBER_DB_SHARED: 'a' },
    }), definition('a'))).toBe(true);
    expect(isSharedPointerMisconfigured(pointer(), definition('a'), [
      { alias: 'a', kind: 'toml-missing', mode: 'readonly' },
    ])).toBe(true);
  });

  test('starts a new definition in the current project', () => {
    expect(newDefinitionProjectIds('path_a')).toEqual(['path_a']);
    expect(newDefinitionProjectIds(null)).toBeUndefined();
  });

  test('resolves the starting scope from the edited definition and the project list', () => {
    expect(initialSharedScope({
      existingProjectIds: ['path_a', 'path_b'],
      isNewDefinition: false,
      defaultProjectId: 'path_c',
      hasProjects: true,
    })).toEqual({ mode: 'projects', selected: ['path_a', 'path_b'] });

    expect(initialSharedScope({
      existingProjectIds: null,
      isNewDefinition: false,
      defaultProjectId: 'path_a',
      hasProjects: true,
    })).toEqual({ mode: 'all', selected: [] });

    expect(initialSharedScope({
      existingProjectIds: null,
      isNewDefinition: true,
      defaultProjectId: 'path_a',
      hasProjects: true,
    })).toEqual({ mode: 'projects', selected: ['path_a'] });

    // No project is selected in the settings, but projects exist: force an
    // explicit choice instead of silently sharing with everyone.
    expect(initialSharedScope({
      existingProjectIds: null,
      isNewDefinition: true,
      defaultProjectId: null,
      hasProjects: true,
    })).toEqual({ mode: 'projects', selected: [] });

    // Nothing to choose from yet, so a global definition is the only option.
    expect(initialSharedScope({
      existingProjectIds: null,
      isNewDefinition: true,
      defaultProjectId: null,
      hasProjects: false,
    })).toEqual({ mode: 'all', selected: [] });
  });

  test('uses a singular label when a definition is scoped to one project', () => {
    expect(scopeCountKey(1)).toBe('settings.sharedDb.scope.countOne');
    expect(scopeCountKey(0)).toBe('settings.sharedDb.scope.count');
    expect(scopeCountKey(4)).toBe('settings.sharedDb.scope.count');
  });

  test('labels a project by its name, then its folder, then its id', () => {
    expect(projectLabelOf(project('path_a', '  Team API  ', 'D:/work/api'))).toBe('Team API');
    expect(projectLabelOf(project('path_b', '   ', 'D:/work/billing'))).toBe('billing');
  });

  test('filters projects by name and path without losing the stored order', () => {
    const projects = [
      project('path_a', 'Team API', 'D:/work/api'),
      project('path_b', undefined, 'D:/work/billing'),
    ];
    expect(filterScopeProjects(projects, '').map((entry) => entry.id)).toEqual(['path_a', 'path_b']);
    expect(filterScopeProjects(projects, 'team').map((entry) => entry.id)).toEqual(['path_a']);
    expect(filterScopeProjects(projects, 'BILLING').map((entry) => entry.id)).toEqual(['path_b']);
  });

  test('reports selected projects that are no longer on this machine', () => {
    const projects = [project('path_a', 'Team API')];
    expect(missingScopeProjectIds(['path_a', 'path_gone'], projects)).toEqual(['path_gone']);
    expect(missingScopeProjectIds([], projects)).toEqual([]);
  });

  test('resolves scope ids to projects in the selection order and separates unsupported ones', () => {
    const projects = [
      project('path_a', 'Team API'),
      project('path_b', 'Billing'),
      project('node_x', 'Remote', '/nodes/a1b2c3d4e5f6/srv/app'),
    ];
    expect(resolveScopeProjects(['path_b', 'path_gone', 'path_a', 'path_b', 'node_x'], projects)).toEqual({
      targets: [projects[1], projects[0]],
      missing: ['path_gone'],
      unsupported: [projects[2]],
    });
  });
});
