import { sharedConfigPathOfServer, sharedRevisionOfServer, sharedSlugOfServer } from '@/lib/db-bindings/dsn';
import type { SharedDbDefinition } from '@/lib/db-bindings/dsn';
import type { McpServerWithScope } from '@/stores/useMcpConfigStore';

/** Definitions this project has no pointer for yet, limited to its visible scope. */
export const sharedDefinitionsToEnable = (
  definitions: readonly SharedDbDefinition[],
  servers: readonly McpServerWithScope[],
  projectId: string | null = null,
): SharedDbDefinition[] => {
  const enabled = new Set(servers.map(sharedSlugOfServer).filter((slug): slug is string => slug !== null));
  return definitions.filter(
    (definition) => !enabled.has(definition.alias) && isSharedDefinitionInProjectScope(definition, projectId),
  );
};

/** A definition without a project list is visible everywhere. */
export const isSharedDefinitionInProjectScope = (
  definition: SharedDbDefinition,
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

/** The definition changed since this project last reloaded its pointer. */
export const isSharedPointerStale = (
  server: McpServerWithScope,
  definition: SharedDbDefinition,
): boolean => sharedRevisionOfServer(server) !== definition.updatedAt;

/**
 * The pointer's `--config` does not name either TOML of its definition (a moved
 * data directory, or a hand-edited entry). It can be rewritten from the
 * definition without losing anything.
 */
export const isSharedPointerMisconfigured = (
  server: McpServerWithScope,
  definition: SharedDbDefinition,
): boolean => {
  const configPath = sharedConfigPathOfServer(server);
  return configPath !== definition.readonlyConfigPath && configPath !== definition.readwriteConfigPath;
};
