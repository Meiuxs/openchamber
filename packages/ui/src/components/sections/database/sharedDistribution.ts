import type { DbBindingView } from '@/lib/db-bindings/dsn';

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
  /** Loads the project's v2 bindings so an existing shared enable can be recognised. */
  loadProject: (directory: string) => Promise<readonly DbBindingView[] | null>;
  /** Enables the shared definition in one project through `/api/db/v2/bindings`. */
  enableShared: (input: {
    directory: string;
    sharedSlug: string;
    readonly: boolean;
    dbhubVersion: string;
  }) => Promise<{ ok: true } | { ok: false; message?: string }>;
}

/**
 * Creates a read-only shared binding in each target project. Projects that
 * already have a binding under the same alias or shared slug are reported and
 * left untouched.
 */
export const distributeSharedPointer = async (input: {
  definition: { slug: string; alias: string };
  targets: readonly SharedDistributionTarget[];
  version: string;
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
    let bindings: readonly DbBindingView[] | null;
    try {
      bindings = await input.deps.loadProject(project.directory);
    } catch {
      bindings = null;
    }
    if (!bindings) {
      outcome.unavailable.push(project.label);
      continue;
    }

    const existing = bindings.find((binding) =>
      binding.sharedSlug === input.definition.slug
      || binding.sharedSlug === input.definition.alias
      || binding.alias === input.definition.alias);
    if (existing) {
      const sameShared = existing.sharedSlug === input.definition.slug
        || existing.sharedSlug === input.definition.alias;
      if (sameShared) outcome.already.push(project.label);
      else outcome.conflict.push(project.label);
      continue;
    }

    try {
      const created = await input.deps.enableShared({
        directory: project.directory,
        sharedSlug: input.definition.slug,
        readonly: true,
        dbhubVersion: input.version,
      });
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
