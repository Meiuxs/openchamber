import { readSharedRecord } from './bindings.js';
import { probeBinding } from './probe.js';
import {
  dbSecretStore,
  resolveBindingForSession,
  sshWithSecrets,
  toolsViewOf,
} from './service.js';
import type { DbProbeResult, ResolvedDbBinding } from './types.js';

export const probeProjectBinding = async (input: {
  directory: string;
  id: string;
  env?: NodeJS.ProcessEnv | undefined;
}): Promise<DbProbeResult> => {
  const request: Parameters<typeof resolveBindingForSession>[0] = { directory: input.directory, source: input.id };
  if (input.env) request.env = input.env;
  const resolved = await resolveBindingForSession(request);
  if (!resolved.ok) return { ok: false, kind: 'config', error: resolved.message };
  return await probeBinding({ binding: resolved.binding });
};

export const probeSharedDefinition = async (
  slug: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<DbProbeResult> => {
  const shared = await readSharedRecord(slug, env);
  if (!shared) return { ok: false, kind: 'config', error: 'That shared database does not exist' };
  const store = dbSecretStore(env);
  const password = shared.secrets.dsn ? await store.get(shared.secrets.dsn).catch(() => null) : '';
  if (shared.secrets.dsn && password === null) {
    return { ok: false, kind: 'config', error: 'The stored password is missing; enter it again' };
  }
  let sshPassword: string | undefined;
  let passphrase: string | undefined;
  if (shared.ssh?.auth === 'password' && shared.secrets.sshPassword) {
    const value = await store.get(shared.secrets.sshPassword).catch(() => null);
    if (!value) return { ok: false, kind: 'config', error: 'The stored SSH password is missing; enter it again' };
    sshPassword = value;
  }
  if (shared.secrets.sshPassphrase) {
    const value = await store.get(shared.secrets.sshPassphrase).catch(() => null);
    if (!value) return { ok: false, kind: 'config', error: 'The stored SSH key passphrase is missing; enter it again' };
    passphrase = value;
  }
  const ssh = sshWithSecrets(shared.ssh, sshPassword, passphrase);
  const binding: ResolvedDbBinding = {
    bindingId: `shared:${shared.alias}`,
    alias: shared.alias,
    engine: shared.engine,
    host: shared.host,
    port: shared.port,
    database: shared.database,
    username: shared.username,
    password: password ?? '',
    sslMode: shared.sslMode,
    readonly: true,
    dbhubVersion: '2.2.0',
    maxRows: shared.maxRows,
    queryTimeout: shared.queryTimeout,
    ssh,
    ...toolsViewOf(shared.tools),
    shared: true,
    sharedSlug: shared.alias,
    directory: '',
  };
  return await probeBinding({ binding });
};
