import path from 'node:path';

import type { Application } from '../shared/http-contracts.js';
import { isString } from '../shared/object-guards.js';
import { createGitCredentialBroker } from '../git/credential-broker.js';
import { createHttpsCredentialReference, parseGitCredentialReference } from '../git/credential-resolver.js';
import { managedSshCommand } from '../git/managed-transport.js';
import { getWorktreeBootstrapStatus } from '../git/service.js';
import { createOpenCodeClient } from '../openchamber-sessions/opencode-client.js';
import { worktreeSetupOf } from '../projects/worktree-setup.js';
import type { createProjectConfigRuntime } from '../projects/project-config.js';
import type { createSettingsRuntime } from '../settings/settings-runtime.js';
import type { registerScheduledTaskRoutes } from '../scheduled-tasks/routes.js';
import { createGitlabIssueDispatcher } from '../gitlab-issues/dispatcher.js';
import { createClientForAccount, createGitlabIssueApi } from '../gitlab-issues/gitlab.js';
import { registerGitlabIssueRoutes } from '../gitlab-issues/routes.js';
import { createGitlabIssueWorkspace } from '../gitlab-issues/workspace.js';
import type { DispatcherDependencies } from '../gitlab-issues/dispatcher.js';
import type { GitlabIssueRouteDependencies } from '../gitlab-issues/routes.js';
import type { WorkspaceOptions } from '../gitlab-issues/workspace.js';

type SettingsRuntime = ReturnType<typeof createSettingsRuntime>;
type ScheduledTaskOptions = Parameters<typeof registerScheduledTaskRoutes>[1];
type SettingsProjectList = Awaited<ReturnType<DispatcherDependencies['listProjects']>>;

export type GitlabIssueRuntimeOptions = {
  app: Application;
  dataDir: string;
  readSettings: SettingsRuntime['readSettingsFromDiskMigrated'];
  sanitizeProjects: ScheduledTaskOptions['sanitizeProjects'];
  authStore: DispatcherDependencies['authStore'];
  bindingService: DispatcherDependencies['bindingService'];
  credentialResolver: DispatcherDependencies['credentialResolver'];
  sshCredentialStore: { lookup: (keyId: string) => Promise<{ privateKeyPath?: string | null } | null> };
  worktreeBootstrapStore: DispatcherDependencies['worktreeBootstrapStore'];
  projectConfigRuntime: Pick<ReturnType<typeof createProjectConfigRuntime>, 'readProjectSetup'>;
  spawn: NonNullable<WorkspaceOptions['spawnImpl']>;
  gitBinary: string;
  buildOpenCodeUrl: (path: string, prefixOverride?: string | null) => string;
  getOpenCodeAuthHeaders: () => Record<string, string>;
  waitForOpenCodeReady: NonNullable<DispatcherDependencies['waitForOpenCodeReady']>;
  emitSessionCreatedEvent: NonNullable<DispatcherDependencies['onSessionCreated']>;
  normalizeDirectoryPath: GitlabIssueRouteDependencies['normalizeDirectoryPath'];
};

export const startGitlabIssueRuntime = (options: GitlabIssueRuntimeOptions) => {
  const readProjects = async (): Promise<SettingsProjectList> =>
    options.sanitizeProjects((await options.readSettings())?.projects || []);
  const credentialBroker = createGitCredentialBroker();
  const dispatcher = createGitlabIssueDispatcher({
    listProjects: readProjects,
    authStore: options.authStore,
    bindingService: options.bindingService,
    credentialResolver: options.credentialResolver,
    createHttpsCredentialReference,
    resolveSshCommand: async (credentialId) => {
      let reference: ReturnType<typeof parseGitCredentialReference> | null = null;
      try { reference = parseGitCredentialReference(credentialId); } catch { return null; }
      if (!reference || reference.transport !== 'ssh') return null;
      const key = await options.sshCredentialStore.lookup(reference.keyId);
      return key?.privateKeyPath ? managedSshCommand(key.privateKeyPath) : null;
    },
    worktreeBootstrapStore: options.worktreeBootstrapStore,
    resolveWorktreeSetup: async (project) => worktreeSetupOf(
      await options.projectConfigRuntime.readProjectSetup(project.id),
      project.path,
    ),
    worktreeSetupState: async ({ directory, bootstrapStore }) => {
      if (!directory || !bootstrapStore) return 'ready';
      const status = await getWorktreeBootstrapStatus(directory, { bootstrapStore });
      if (!status || status.status === 'ready') return 'ready';
      return status.status === 'failed' ? 'failed' : 'pending';
    },
    apiFactory: ({ origin, account }) => createGitlabIssueApi({
      client: createClientForAccount(origin, account),
    }),
    workspace: createGitlabIssueWorkspace({
      spawnImpl: options.spawn,
      gitBinary: options.gitBinary,
      credentialBroker,
    }),
    clientFactory: ({ directory }) => createOpenCodeClient({
      baseUrl: options.buildOpenCodeUrl('/', '').replace(/\/$/, ''),
      headers: options.getOpenCodeAuthHeaders(),
      directory,
    }),
    waitForOpenCodeReady: options.waitForOpenCodeReady,
    onSessionCreated: options.emitSessionCreatedEvent,
    artifactsDirectory: async () => {
      const value = (await options.readSettings())?.artifactsDirectory;
      return isString(value) ? value : null;
    },
    ledgerPath: path.join(options.dataDir, 'gitlab-issue-runs.json'),
    logger: console,
  });
  dispatcher.start();
  registerGitlabIssueRoutes(options.app, {
    readProjects,
    bindingService: options.bindingService,
    authStore: options.authStore,
    normalizeDirectoryPath: options.normalizeDirectoryPath,
    dispatcher,
    logger: console,
  });
  return {
    stop: async () => {
      await dispatcher.close();
      await credentialBroker.close();
    },
  };
};
