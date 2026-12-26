import { newSecretRef, type DbSecretStore } from './secrets.js';
import type { DbBindingRecord, DbSharedRecord } from './types.js';

export const sameConnection = (left: DbBindingRecord, right: DbSharedRecord): boolean => (
  left.engine === right.engine
  && left.host === right.host
  && left.port === right.port
  && left.database === right.database
  && left.username === right.username
  && left.sslMode === right.sslMode
  && (left.sslRootCert ?? '') === (right.sslRootCert ?? '')
  && (left.sslCert ?? '') === (right.sslCert ?? '')
  && (left.sslKey ?? '') === (right.sslKey ?? '')
  && JSON.stringify(left.ssh ?? null) === JSON.stringify(right.ssh ?? null)
);

export const secretValueOf = async (store: DbSecretStore, ref: string | undefined): Promise<string | null> => (
  ref ? await store.get(ref).catch(() => null) : null
);

export const copySecretRefs = async (store: DbSecretStore, source: DbBindingRecord['secrets'], created: string[]): Promise<DbSharedRecord['secrets']> => {
  const refs: DbSharedRecord['secrets'] = {};
  const dsn = await secretValueOf(store, source.dsn);
  if (source.dsn && dsn !== null) {
    const ref = newSecretRef();
    await store.set(ref, dsn);
    created.push(ref);
    refs.dsn = ref;
  }
  const sshPassword = await secretValueOf(store, source.sshPassword);
  if (source.sshPassword && sshPassword !== null) {
    const ref = newSecretRef();
    await store.set(ref, sshPassword);
    created.push(ref);
    refs.sshPassword = ref;
  }
  const sshPassphrase = await secretValueOf(store, source.sshPassphrase);
  if (source.sshPassphrase && sshPassphrase !== null) {
    const ref = newSecretRef();
    await store.set(ref, sshPassphrase);
    created.push(ref);
    refs.sshPassphrase = ref;
  }
  return refs;
};
