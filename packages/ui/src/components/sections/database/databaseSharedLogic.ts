import type { DbBindingView, DbSharedView } from '@/lib/db-bindings/dsn';
import type { I18nKey } from '@/lib/i18n';
import type { ProjectEntry } from '@/lib/api/types';
import { formatDirectoryName } from '@/lib/utils';
import { locationOf } from '@/lib/locations/location';

/** Definitions this project has no shared binding for yet, limited to its visible scope. */
export const sharedDefinitionsToEnable = (
  definitions: readonly DbSharedView[],
  bindings: readonly DbBindingView[],
  projectId: string | null,
): DbSharedView[] => {
  const enabled = new Set(
    bindings
      .map((binding) => binding.sharedSlug)
      .filter((slug): slug is string => typeof slug === 'string' && slug !== ''),
  );
  return definitions.filter(
    (definition) => !enabled.has(definition.slug) && isSharedDefinitionInProjectScope(definition, projectId),
  );
};

export const isSharedScopeSupportedDirectory = (directory: string | null | undefined): boolean =>
  Boolean(directory) && locationOf(directory).kind === 'local';

export const isLocalSharedProject = (project: ProjectEntry): boolean =>
  isSharedScopeSupportedDirectory(project.path);

/** A definition without a project list is visible everywhere. */
export const isSharedDefinitionInProjectScope = (
  definition: Pick<DbSharedView, 'projectIds'>,
  projectId: string | null,
): boolean => {
  if (!definition.projectIds || definition.projectIds.length === 0) return true;
  return projectId !== null && definition.projectIds.includes(projectId);
};

/** The API stores no list at all when the definition is meant for every project. */
export const sharedScopePayload = (
  allProjects: boolean,
  selected: readonly string[],
): string[] | undefined => (allProjects ? undefined : [...selected]);

/** A definition created from inside a project starts scoped to that project. */
export const newDefinitionProjectIds = (projectId: string | null): string[] | undefined =>
  projectId ? [projectId] : undefined;

interface SharedScopeSelection {
  mode: 'projects' | 'all';
  selected: string[];
}

/**
 * The scope a dialog opens in. An existing definition keeps its list; a new one
 * starts in the current project. With projects on the machine but no current
 * one, it asks for an explicit choice instead of quietly sharing everywhere.
 */
export const initialSharedScope = (input: {
  existingProjectIds: readonly string[] | null;
  isNewDefinition: boolean;
  defaultProjectId: string | null;
  hasProjects: boolean;
}): SharedScopeSelection => {
  const existing = input.existingProjectIds ?? [];
  if (existing.length > 0) return { mode: 'projects', selected: [...existing] };
  if (!input.isNewDefinition) return { mode: 'all', selected: [] };
  if (input.defaultProjectId) return { mode: 'projects', selected: [input.defaultProjectId] };
  return input.hasProjects
    ? { mode: 'projects', selected: [] }
    : { mode: 'all', selected: [] };
};

/** Counted scope labels need a singular form: the template engine has no plurals. */
export const scopeCountKey = (count: number): I18nKey =>
  count === 1 ? 'settings.sharedDb.scope.countOne' : 'settings.sharedDb.scope.count';

export const projectLabelOf = (project: ProjectEntry): string =>
  project.label?.trim() || formatDirectoryName(project.path) || project.id;

/** Projects matching a scope-picker search, in their stored order. */
export const filterScopeProjects = (
  projects: readonly ProjectEntry[],
  query: string,
): ProjectEntry[] => {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...projects];
  return projects.filter((project) =>
    projectLabelOf(project).toLowerCase().includes(needle)
    || project.path.toLowerCase().includes(needle));
};

/** Selected ids that no longer match a project on this machine. */
export const missingScopeProjectIds = (
  selected: readonly string[],
  projects: readonly ProjectEntry[],
): string[] => {
  const known = new Set(projects.map((project) => project.id));
  return selected.filter((id) => !known.has(id));
};

/** Map a stored scope list to project entries, keeping the selection order. */
export const resolveScopeProjects = (
  projectIds: readonly string[],
  projects: readonly ProjectEntry[],
): { targets: ProjectEntry[]; missing: string[]; unsupported: ProjectEntry[] } => {
  const byId = new Map(projects.map((project) => [project.id, project]));
  const targets: ProjectEntry[] = [];
  const missing: string[] = [];
  const unsupported: ProjectEntry[] = [];
  for (const id of new Set(projectIds)) {
    const project = byId.get(id);
    if (!project) missing.push(id);
    else if (isLocalSharedProject(project)) targets.push(project);
    else unsupported.push(project);
  }
  return { targets, missing, unsupported };
};
