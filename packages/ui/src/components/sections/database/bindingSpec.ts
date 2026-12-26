import {
  DB_ENGINE_PORTS,
  DEFAULT_DBHUB_VERSION,
  DEFAULT_QUERY_TIMEOUT_SECONDS,
  type DbBindingSpec,
  type DbEngine,
} from '@/lib/db-bindings/dsn';

/** Radix selects reject an empty value, so "no sslmode" travels as this sentinel. */
export const SSL_DEFAULT = 'default';

export const ENGINE_LABELS: Record<DbEngine, string> = {
  mysql: 'MySQL',
  postgresql: 'PostgreSQL',
  mariadb: 'MariaDB',
  sqlserver: 'SQL Server',
  sqlite: 'SQLite',
  oracle: 'Oracle',
  clickhouse: 'ClickHouse',
};

export const emptySpec = (): DbBindingSpec => ({
  id: null,
  alias: '',
  engine: 'mysql',
  host: '',
  port: DB_ENGINE_PORTS.mysql,
  database: '',
  username: '',
  password: '',
  sslMode: '',
  sslRootCert: '',
  sslCert: '',
  sslKey: '',
  readonly: true,
  dbhubVersion: DEFAULT_DBHUB_VERSION,
  maxRows: null,
  queryTimeout: DEFAULT_QUERY_TIMEOUT_SECONDS,
  ssh: null,
  tools: { explainSql: false, healthCheck: false },
  hasPassword: false,
  hasSshPassword: false,
  hasSshPassphrase: false,
});
