import type { DbSecretStore } from './secrets.js';
import type { DbBindingRecord, DbBindingStatus, DbSharedRecord } from './types.js';

const secretAvailable = async (store: DbSecretStore, ref: string | undefined): Promise<boolean> => {
  if (!ref) return true;
  try {
    return (await store.get(ref)) !== null;
  } catch {
    return false;
  }
};

export const statusOfRecord = async (record: DbBindingRecord, store: DbSecretStore): Promise<DbBindingStatus> => {
  if (record.secrets.dsn && !(await secretAvailable(store, record.secrets.dsn))) return 'missingSecret';
  if (record.secrets.sshPassword && !(await secretAvailable(store, record.secrets.sshPassword))) return 'missingSecret';
  if (record.secrets.sshPassphrase && !(await secretAvailable(store, record.secrets.sshPassphrase))) return 'missingSecret';
  return 'ready';
};

export const sharedSecretsMissing = async (definition: DbSharedRecord, store: DbSecretStore): Promise<boolean> => {
  if (!(await secretAvailable(store, definition.secrets.dsn))) return true;
  if (definition.secrets.sshPassword && !(await secretAvailable(store, definition.secrets.sshPassword))) return true;
  if (definition.secrets.sshPassphrase && !(await secretAvailable(store, definition.secrets.sshPassphrase))) return true;
  return false;
};
