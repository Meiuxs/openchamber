import fsPromises from 'node:fs/promises';
import path from 'node:path';

import { readOpenCodeCredentialEntries, readOpenCodeCredentials, readOpenCodeProviders } from '../opencode/auth.js';
import { readConfigLayers } from '../opencode/config-files.js';
import { resolveConfigApiKey } from '../quota/utils/auth.js';
import { isDebugLogging } from '../log-level.js';
import { isRecord, isString } from '../shared/object-guards.js';
import { createAccountResolver } from './policy.js';
import { createRateGateRuntime } from './runtime.js';

type RateGateDependencies = Parameters<typeof createRateGateRuntime>[0];

type ServerRateGateAuthSources = {
  readCredentialEntries: typeof readOpenCodeCredentialEntries;
  readCredentialMap: typeof readOpenCodeCredentials;
  readProviders: typeof readOpenCodeProviders;
};

type ServerRateGateDependencies = Pick<
  RateGateDependencies,
  'readSettings' | 'readPolicy' | 'authorizeRequest' | 'isPluginSupported'
> & Required<Pick<RateGateDependencies, 'broadcast'>> & {
  instanceDir: string;
  authSources?: Partial<ServerRateGateAuthSources>;
};

const defaultAuthSources: ServerRateGateAuthSources = {
  readCredentialEntries: readOpenCodeCredentialEntries,
  readCredentialMap: readOpenCodeCredentials,
  readProviders: readOpenCodeProviders,
};

const readProviderOptions = (providerID: string) => {
  const providers = readConfigLayers().mergedConfig?.provider;
  if (!isRecord(providers)) return null;
  const provider = providers[providerID];
  if (!isRecord(provider) || !isRecord(provider.options)) return null;
  return provider.options;
};

const readProviderConfig = (providerID: string) => {
  const options = readProviderOptions(providerID);
  if (!options) return null;
  type ProviderConfig = { apiKey?: string; baseURL?: string };
  const config: ProviderConfig = {};
  if (isString(options.apiKey)) {
    const apiKey = resolveConfigApiKey(options.apiKey);
    if (apiKey) config.apiKey = apiKey;
  }
  if (isString(options.baseURL)) {
    const baseURL = resolveConfigApiKey(options.baseURL);
    if (baseURL) config.baseURL = baseURL;
  }
  return config;
};

const buildAuthSources = (overrides?: Partial<ServerRateGateAuthSources>): ServerRateGateAuthSources => ({
  readCredentialEntries: overrides?.readCredentialEntries ?? defaultAuthSources.readCredentialEntries,
  readCredentialMap: overrides?.readCredentialMap ?? defaultAuthSources.readCredentialMap,
  readProviders: overrides?.readProviders ?? defaultAuthSources.readProviders,
});

const createServerAccountResolver = (sources: ServerRateGateAuthSources) => {
  const readProviderIntegrationID = async (providerID: string) => {
    try {
      const providers = await sources.readProviders();
      const provider = providers.find((candidate) => candidate.id === providerID);
      return provider?.integrationID ?? providerID;
    } catch {
      return providerID;
    }
  };

  return createAccountResolver({
    readCredentialEntries: async () => (await sources.readCredentialEntries()).map((entry) => ({
      id: entry.id,
      integrationID: entry.integrationID,
      active: entry.active,
      label: entry.label ?? null,
      value: entry.value.type === 'key'
        ? { type: 'key' as const, key: entry.value.key }
        : entry.value.type === 'oauth'
          ? { type: 'oauth' as const, access: entry.value.access, refresh: entry.value.refresh }
          : { type: entry.value.type },
    })),
    readCredentialMap: async () => {
      const credentials = await sources.readCredentialMap();
      const entries: Record<string, { key: string; label?: string }> = {};
      for (const [providerID, entry] of Object.entries(credentials)) {
        if (entry.type !== 'api') continue;
        entries[providerID] = entry.label === undefined
          ? { key: entry.key }
          : { key: entry.key, label: entry.label };
      }
      return entries;
    },
    readProviderConfig,
    resolveIntegrationID: readProviderIntegrationID,
  });
};

export const createServerRateGateRuntime = (deps: ServerRateGateDependencies) => {
  const sources = buildAuthSources(deps.authSources);
  const resolveAccount = createServerAccountResolver(sources);
  return createRateGateRuntime({
    instanceDir: deps.instanceDir,
    fs: {
      mkdir: async (target, options) => { await fsPromises.mkdir(target, options); },
      writeFile: (target, data, encoding) => fsPromises.writeFile(target, data, encoding),
    },
    path,
    readSettings: deps.readSettings,
    readPolicy: deps.readPolicy,
    resolveAccount,
    resolveCredentialAccount: (credentialID, providerID) => resolveAccount.resolveCredential(credentialID, providerID),
    invalidateAccount: (providerID) => resolveAccount.invalidate(providerID),
    resolveProviderBaseUrl: (providerID) => readProviderConfig(providerID)?.baseURL ?? null,
    authorizeRequest: deps.authorizeRequest,
    isPluginSupported: deps.isPluginSupported,
    broadcast: deps.broadcast,
    log: (details) => {
      if (!isDebugLogging()) return;
      console.info('[rate-gate]', JSON.stringify(details));
    },
  });
};
