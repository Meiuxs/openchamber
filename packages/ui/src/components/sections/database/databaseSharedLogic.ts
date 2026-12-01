import { sharedConfigPathOfServer, sharedRevisionOfServer, sharedSlugOfServer } from '@/lib/db-bindings/dsn';
import type { SharedDbDefinition } from '@/lib/db-bindings/dsn';
import type { McpServerWithScope } from '@/stores/useMcpConfigStore';

/** Definitions this project has no pointer for yet. */
export const sharedDefinitionsToEnable = (
  definitions: readonly SharedDbDefinition[],
  servers: readonly McpServerWithScope[],
): SharedDbDefinition[] => {
  const enabled = new Set(servers.map(sharedSlugOfServer).filter((slug): slug is string => slug !== null));
  return definitions.filter((definition) => !enabled.has(definition.alias));
};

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
