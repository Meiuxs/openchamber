import type { JsonObject } from '../shared/json-values.js';

export const DBHUB_DEFAULT_VERSION = '2.2.0';
export const DBHUB_MIN_READONLY_VERSION = '1.4.0';
export const DB_BINDING_VERSION = 2;
export const DEFAULT_MAX_ROWS = 200;
export const DEFAULT_QUERY_TIMEOUT_SECONDS = 60;
export const MAX_QUERY_TIMEOUT_SECONDS = 300;
export const MAX_EXECUTE_SQL_BYTES = 64 * 1024;
export const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
export const MAX_LINE_BYTES = 8 * 1024 * 1024;
export const PROBE_TIMEOUT_MS = 25_000;
export const PROBE_TIMEOUT_SSH_MS = 45_000;

export const DB_ENGINES = ['mysql', 'postgresql', 'mariadb', 'sqlserver', 'sqlite', 'oracle', 'clickhouse'] as const;
export type DbEngine = (typeof DB_ENGINES)[number];

export interface DbToolsConfig {
  explainSql?: boolean | undefined;
  healthCheck?: boolean | undefined;
}

export const normalizeDbTools = (tools: DbToolsConfig | undefined): DbToolsConfig | undefined => {
  if (!tools) return undefined;
  const result: DbToolsConfig = {};
  if (tools.explainSql === true) result.explainSql = true;
  if (tools.healthCheck === true) result.healthCheck = true;
  return result.explainSql === true || result.healthCheck === true ? result : undefined;
};

export const DB_SSL_MODES = ['', 'disable', 'prefer', 'require', 'verify-ca', 'verify-full'] as const;
export type DbSslMode = (typeof DB_SSL_MODES)[number];

export const DB_SSH_AUTH_KINDS = ['key', 'password', 'agent'] as const;
export type DbSshAuthKind = (typeof DB_SSH_AUTH_KINDS)[number];

export interface DbSshConfig {
  host: string;
  port: number;
  user: string;
  auth: DbSshAuthKind;
  keyPath?: string;
  proxyJump?: string;
  hostKeyFingerprint?: string;
}

export interface DbSecretRefs {
  dsn?: string;
  sshPassword?: string;
  sshPassphrase?: string;
}

export interface DbBindingRecord {
  version: 2;
  id: string;
  alias: string;
  engine: DbEngine;
  host: string;
  port: string;
  database: string;
  username: string;
  sslMode: DbSslMode;
  sslRootCert?: string;
  sslCert?: string;
  sslKey?: string;
  readonly: boolean;
  dbhubVersion: string;
  maxRows: number | null;
  queryTimeout: number;
  ssh: DbSshConfig | null;
  tools?: DbToolsConfig;
  secrets: DbSecretRefs;
  createdAt: string;
  updatedAt: string;
}

export interface DbSharedRecord {
  version: 2;
  alias: string;
  engine: DbEngine;
  host: string;
  port: string;
  database: string;
  username: string;
  sslMode: DbSslMode;
  sslRootCert?: string;
  sslCert?: string;
  sslKey?: string;
  readonly: boolean;
  maxRows: number | null;
  queryTimeout: number;
  ssh: DbSshConfig | null;
  tools?: DbToolsConfig;
  secrets: DbSecretRefs;
  projectIds?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface DbSharedEnableRecord {
  version: 2;
  id: string;
  sharedSlug: string;
  readonly: boolean;
  dbhubVersion: string;
  disabled?: boolean;
  maxRows?: number | null;
  queryTimeout?: number;
  createdAt: string;
  updatedAt: string;
}

export interface DbBindingInput {
  alias: string;
  engine: DbEngine;
  host: string;
  port: string;
  database: string;
  username: string;
  password?: string;
  sslMode: DbSslMode;
  sslRootCert?: string;
  sslCert?: string;
  sslKey?: string;
  readonly: boolean;
  dbhubVersion: string;
  maxRows?: number | null;
  queryTimeout?: number;
  tools?: DbToolsConfig;
  ssh?: {
    host: string;
    port?: number;
    user: string;
    auth: DbSshAuthKind;
    keyPath?: string;
    proxyJump?: string;
    hostKeyFingerprint?: string;
    password?: string;
    passphrase?: string;
  } | null;
}

export interface DbSharedInput extends DbBindingInput {
  projectIds?: string[];
}

export interface DbBindingView {
  id: string;
  alias: string;
  engine: DbEngine;
  host: string;
  port: string;
  database: string;
  username: string;
  sslMode: DbSslMode;
  sslRootCert?: string;
  sslCert?: string;
  sslKey?: string;
  readonly: boolean;
  dbhubVersion: string;
  maxRows: number | null;
  queryTimeout: number;
  ssh: {
    host: string;
    port: number;
    user: string;
    auth: DbSshAuthKind;
    keyPath?: string;
    proxyJump?: string;
    hostKeyFingerprint?: string;
  } | null;
  tools?: DbToolsConfig;
  hasPassword: boolean;
  hasSshPassword: boolean;
  hasSshPassphrase: boolean;
  sharedSlug: string | null;
  disabled: boolean;
  status: DbBindingStatus;
  createdAt: string;
  updatedAt: string;
}

export type DbBindingStatus =
  | 'ready'
  | 'missingSecret'
  | 'definitionMissing'
  | 'outOfScope'
  | 'disabled'
  | 'unsupportedRuntime';

export interface DbSharedView {
  slug: string;
  alias: string;
  engine: DbEngine;
  host: string;
  port: string;
  database: string;
  username: string;
  sslMode: DbSslMode;
  sslRootCert?: string;
  sslCert?: string;
  sslKey?: string;
  readonly: boolean;
  maxRows: number | null;
  queryTimeout: number;
  ssh: DbBindingView['ssh'];
  tools?: DbToolsConfig;
  hasPassword: boolean;
  hasSshPassword: boolean;
  hasSshPassphrase: boolean;
  projectIds?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ResolvedDbBinding {
  bindingId: string;
  alias: string;
  engine: DbEngine;
  host: string;
  port: string;
  database: string;
  username: string;
  password: string;
  sslMode: DbSslMode;
  sslRootCert?: string;
  sslCert?: string;
  sslKey?: string;
  readonly: boolean;
  dbhubVersion: string;
  maxRows: number | null;
  queryTimeout: number;
  ssh: (DbSshConfig & { password?: string; passphrase?: string }) | null;
  tools?: DbToolsConfig;
  shared: boolean;
  sharedSlug: string | null;
  directory: string;
  revision?: string;
}

export interface DbStatementResult {
  sql?: string;
  rows: JsonObject[];
  count: number;
  truncated?: boolean;
  shown?: number;
}

export type DbExecuteResult =
  | { ok: true; statements: DbStatementResult[]; messages?: string[]; exported?: { rows: number; paths: string[] }; dbhubVersion?: string }
  | { ok: false; kind: 'request' | 'tool' | 'transport'; error: string; code?: string };

export interface DbToolExecutionInput {
  binding: ResolvedDbBinding;
  readonlyOverride?: boolean;
  tool: 'execute_sql' | 'search_objects';
  arguments: JsonObject;
  maxRows?: number | null;
  timeoutMs?: number;
  export?: 'csv' | 'json' | null;
  exportDir?: string | null;
  signal?: AbortSignal;
}

export interface DbProbeResult {
  ok: boolean;
  kind?: 'config' | 'connection' | 'startup' | 'timeout';
  error?: string;
  detail?: string;
}

export interface DbGatewayApproval {
  action: 'dbhub_execute_sql' | 'dbhub_configure';
  resources: string[];
}

export interface DbGatewayError {
  ok: false;
  code: string;
  message: string;
}

export const approvalActionOfTool = (tool: string): DbGatewayApproval['action'] =>
  tool === 'dbhub_configure' ? 'dbhub_configure' : 'dbhub_execute_sql';
