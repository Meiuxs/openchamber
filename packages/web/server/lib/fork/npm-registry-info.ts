export type NpmRegistryInfoSource = 'policy' | 'env' | 'profile' | 'npmrc' | 'default';

export type NpmRegistryInfo = { url: string | null; source: NpmRegistryInfoSource };

export type NpmRegistryInfoOptions = {
  policyRegistry?: string | null;
  profileRegistry?: string | null;
  env?: NodeJS.ProcessEnv;
  npmrcRegistry?: string | null;
  required?: boolean;
};

const firstConfigured = (...values: Array<string | null | undefined>): string | null => {
  for (const value of values) {
    const trimmed = (value ?? '').trim();
    if (trimmed) return trimmed;
  }
  return null;
};

const validRegistryUrl = (value: string | null): string | null => {
  if (!value) return null;
  try {
    const registry = new URL(value);
    if (!['http:', 'https:'].includes(registry.protocol) || registry.search || registry.hash) return null;
    if (registry.username || registry.password) return null;
    return value;
  } catch {
    return null;
  }
};

export const resolveForkNpmRegistryInfo = (
  options: NpmRegistryInfoOptions,
  readNpmrcRegistry: () => string | null | undefined,
): NpmRegistryInfo => {
  const { policyRegistry, profileRegistry, env = process.env, npmrcRegistry, required = false } = options;

  const fromPolicy = validRegistryUrl(firstConfigured(policyRegistry));
  if (fromPolicy) return { url: fromPolicy, source: 'policy' };
  if (required) return { url: null, source: 'default' };

  const fromEnvironment = validRegistryUrl(firstConfigured(env.OPENCHAMBER_NPM_REGISTRY, env.npm_config_registry, env.NPM_CONFIG_REGISTRY));
  if (fromEnvironment) return { url: fromEnvironment, source: 'env' };

  const fromProfile = validRegistryUrl(firstConfigured(profileRegistry));
  if (fromProfile) return { url: fromProfile, source: 'profile' };

  const fromNpmrc = validRegistryUrl(firstConfigured(npmrcRegistry === undefined ? readNpmrcRegistry() : npmrcRegistry));
  if (fromNpmrc) return { url: fromNpmrc, source: 'npmrc' };

  return { url: null, source: 'default' };
};
