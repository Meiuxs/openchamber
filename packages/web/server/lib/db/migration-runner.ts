import path from 'node:path';

import { dbGatewayAvailabilityFor, isVirtualProjectDirectory } from './gateway-availability.js';
import type { MigrationResult } from './migration.js';
import type { DbSecretStore } from './secrets.js';
import { dbhubDataDirOf } from './session-selection.js';

const migrationRuns = new Map<string, Promise<MigrationResult>>();

const emptyMigration = (): MigrationResult => ({
  migratedBindings: 0,
  migratedShared: 0,
  migratedSharedEnables: 0,
  skipped: [],
  errors: [],
});

export const runProjectMigration = async (input: {
  directory: string;
  env: NodeJS.ProcessEnv;
  secretStore: DbSecretStore;
}): Promise<MigrationResult> => {
  const { directory, env, secretStore } = input;
  if (!path.isAbsolute(directory) || isVirtualProjectDirectory(directory) || !dbGatewayAvailabilityFor(directory).available) return emptyMigration();
  const key = `${path.resolve(directory)}|${dbhubDataDirOf(env)}`;
  let run = migrationRuns.get(key);
  if (!run) {
    run = import('./migration.js')
      .then((module) => module.migrateProject({ directory, secretStore, env }))
      .catch((cause) => {
        const result = emptyMigration();
        result.errors.push(cause instanceof Error ? cause.message : 'Database migration failed');
        return result;
      });
    migrationRuns.set(key, run);
    void run.then((result) => {
      // A failed migration may be retried after the user resolves the conflict
      // in the UI. Keep completed successful runs cached; let only errors retry
      // on the next state read instead of staying stale until server restart.
      if (result.errors.length > 0 && migrationRuns.get(key) === run) {
        migrationRuns.delete(key);
      }
    });
  }
  return await run;
};
