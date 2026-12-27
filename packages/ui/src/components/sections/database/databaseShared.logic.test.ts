import { describe, expect, test } from 'bun:test';

import type { ProjectEntry } from '@/lib/api/types';
import type { DbBindingView, DbSharedView } from '@/lib/db-bindings/dsn';

import {
  filterScopeProjects,
  formatConfigProblem,
  initialSharedScope,
  localBindingConflictOf,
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

const definition = (slug: string, projectIds?: string[]): DbSharedView => ({
  slug,
  alias: slug,
  engine: 'mysql',
  host: 'db.local',
  port: '3306',
  database: slug,
  username: 'u',
  sslMode: '',
  readonly: true,
  maxRows: null,
  queryTimeout: 60,
  ssh: null,
  hasPassword: true,
  hasSshPassword: false,
  hasSshPassphrase: false,
  ...(projectIds ? { projectIds } : {}),
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T01:00:00.000Z',
});

const sharedBinding = (slug: string | null, overrides: Partial<DbBindingView> = {}): DbBindingView => ({
  id: `bnd_${slug ?? 'local'}`,
  alias: slug ?? 'local',
  engine: 'mysql',
  host: 'db.local',
  port: '3306',
  database: 'app',
  username: 'u',
  sslMode: '',
  readonly: true,
  dbhubVersion: '2.2.0',
  maxRows: null,
  queryTimeout: 60,
  ssh: null,
  hasPassword: true,
  hasSshPassword: false,
  hasSshPassphrase: false,
  sharedSlug: slug,
  disabled: false,
  status: slug ? 'ready' : 'ready',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T01:00:00.000Z',
  ...overrides,
});

describe('database shared logic', () => {
  test('lists definitions that have no shared binding yet', () => {
    const definitions = [definition('a'), definition('b')];
    expect(sharedDefinitionsToEnable(definitions, [], null)).toHaveLength(2);
    expect(sharedDefinitionsToEnable(definitions, [sharedBinding('a')], null).map((entry) => entry.slug)).toEqual(['b']);
    // A local binding with an unrelated alias does not hide a shared definition.
    expect(sharedDefinitionsToEnable(definitions, [sharedBinding(null)], null)).toHaveLength(2);
  });

  test('detects a local binding that blocks a shared definition with the same name', () => {
    const shared = definition('orders');
    expect(localBindingConflictOf(shared, [])).toBeNull();
    expect(localBindingConflictOf(shared, [sharedBinding(null, { alias: 'billing' })])).toBeNull();
    expect(localBindingConflictOf(shared, [sharedBinding('orders')])).toBeNull();
    expect(localBindingConflictOf(shared, [sharedBinding(null, { alias: 'orders' })])?.alias).toBe('orders');
  });

  test('localizes the migration alias conflict while keeping unknown details verbatim', () => {
    const t = (key: string, params?: Record<string, string>) => (
      params ? `${key}:${Object.values(params).join(',')}` : key
    );
    expect(formatConfigProblem(
      'binding "legacy-orders": could not save the shared database reference "orders" (Another database binding already uses this name)',
      t as never,
    )).toBe('settings.sharedDb.project.sectionTitle: settings.sharedDb.toast.nameConflict:orders');
    expect(formatConfigProblem(
      'binding "orders": could not save the shared database reference (Another database binding already uses this name)',
      t as never,
    )).toBe('settings.sharedDb.project.sectionTitle: settings.sharedDb.toast.nameConflict:orders');
    expect(formatConfigProblem('binding "orders": could not verify the shared database reference', t as never))
      .toBe('binding "orders": could not verify the shared database reference');
  });

  test('offers only the definitions whose scope includes the current project', () => {
    const definitions = [
      definition('everywhere'),
      definition('team', ['path_a', 'path_b']),
    ];
    expect(sharedDefinitionsToEnable(definitions, [], 'path_a').map((entry) => entry.slug))
      .toEqual(['everywhere', 'team']);
    expect(sharedDefinitionsToEnable(definitions, [], 'path_c').map((entry) => entry.slug))
      .toEqual(['everywhere']);
    expect(sharedDefinitionsToEnable(definitions, [], null).map((entry) => entry.slug))
      .toEqual(['everywhere']);
    expect(sharedDefinitionsToEnable(definitions, [
      sharedBinding('team'),
    ], 'path_a').map((entry) => entry.slug)).toEqual(['everywhere']);
  });

  test('sends no project list when every project may see the definition', () => {
    expect(sharedScopePayload(true, ['path_a'])).toBeUndefined();
    expect(sharedScopePayload(false, ['path_a', 'path_b'])).toEqual(['path_a', 'path_b']);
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
