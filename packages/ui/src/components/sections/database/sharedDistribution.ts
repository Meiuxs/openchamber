import { buildSharedPointerDraft, sharedSlugOfServer, type SharedDbDefinition } from '@/lib/db-bindings/dsn';
import type { McpDraft, McpServerWithScope } from '@/stores/useMcpConfigStore';

interface SharedDistributionTarget {
  label: string;
  directory: string;
}

interface SharedDistributionOutcome {
  enabled: string[];
  already: string[];
  conflict: string[];
  unavailable: string[];
  failed: Array<{ project: string; error: string }>;
}

interface SharedDistributionDeps {
  /** Loads the project's MCP config so an existing entry can be recognised. */
  loadProject: (directory: string) => Promise<boolean>;
  existingServerOf: (directory: string) => McpServerWithScope | undefined;
  createPointer: (draft: McpDraft, directory: string) => Promise<{ ok: true } | { ok: false; message?: string }>;
}

/**
 * Writes a read-only pointer for a shared definition into each project. Projects
 * that already have an entry (to this definition or another one under the same
 * name) are reported and left untouched.
 */
export const distributeSharedPointer = async (input: {
  definition: SharedDbDefinition;
  targets: readonly SharedDistributionTarget[];
  version: string;
  npmRegistry: string | null;
  deps: SharedDistributionDeps;
}): Promise<SharedDistributionOutcome> => {
  const outcome: SharedDistributionOutcome = {
    enabled: [],
    already: [],
    conflict: [],
    unavailable: [],
    failed: [],
  };

  for (const project of input.targets) {
    let loaded: boolean;
    try {
      loaded = await input.deps.loadProject(project.directory);
    } catch {
      loaded = false;
    }
    if (!loaded) {
      outcome.unavailable.push(project.label);
      continue;
    }

    const existing = input.deps.existingServerOf(project.directory);
    if (existing) {
      const slug = sharedSlugOfServer(existing);
      if (slug === input.definition.alias && existing.disabled !== true) outcome.already.push(project.label);
      else outcome.conflict.push(project.label);
      continue;
    }

    const draft = buildSharedPointerDraft({
      alias: input.definition.alias,
      version: input.version,
      readonly: true,
      configPath: input.definition.readonlyConfigPath,
      revision: input.definition.updatedAt,
      npmRegistry: input.npmRegistry,
    });
    try {
      const created = await input.deps.createPointer(draft, project.directory);
      if (created.ok) outcome.enabled.push(project.label);
      else outcome.failed.push({ project: project.label, error: created.message ?? 'unknown' });
    } catch (error) {
      outcome.failed.push({
        project: project.label,
        error: error instanceof Error ? error.message : 'unknown',
      });
    }
  }

  return outcome;
};
