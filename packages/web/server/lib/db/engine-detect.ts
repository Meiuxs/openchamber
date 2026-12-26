import type { DbEngine } from './types.js';

export const DB_ENGINE_DEFAULT_PORTS = {
  mysql: '3306',
  mariadb: '3306',
  postgresql: '5432',
  sqlserver: '1433',
  sqlite: '',
  oracle: '1521',
  clickhouse: '8123',
} satisfies Record<DbEngine, string>;

export const engineForScheme = (scheme: string): DbEngine | undefined => {
  switch (scheme.toLowerCase()) {
    case 'mysql':
      return 'mysql';
    case 'mariadb':
      return 'mariadb';
    case 'postgres':
    case 'postgresql':
    case 'pgsql':
      return 'postgresql';
    case 'sqlserver':
    case 'mssql':
      return 'sqlserver';
    case 'sqlite':
      return 'sqlite';
    case 'oracle':
      return 'oracle';
    case 'clickhouse':
      return 'clickhouse';
    default:
      return undefined;
  }
};

export const engineFromText = (value: string): DbEngine | undefined => {
  const lower = value.toLowerCase();
  if (lower.includes('mariadb')) return 'mariadb';
  if (lower.includes('mysql')) return 'mysql';
  if (lower.includes('postgres') || lower.includes('pgsql')) return 'postgresql';
  if (lower.includes('sqlserver') || lower.includes('mssql') || lower.includes('sql server')) return 'sqlserver';
  if (lower.includes('sqlite')) return 'sqlite';
  if (lower.includes('oracle')) return 'oracle';
  if (lower.includes('clickhouse')) return 'clickhouse';
  return undefined;
};

export const engineFromKey = (rawKey: string): DbEngine | undefined => {
  if (rawKey.includes('mariadb')) return 'mariadb';
  if (rawKey.includes('mysql')) return 'mysql';
  if (rawKey.includes('postgres') || rawKey.includes('pgsql') || /(?:^|[._-])pg(?:[._-]|$)/.test(rawKey) || /^pg[a-z]/.test(rawKey)) {
    return 'postgresql';
  }
  if (rawKey.includes('sqlserver') || rawKey.includes('mssql') || rawKey.includes('sql_server')) return 'sqlserver';
  if (rawKey.includes('sqlite')) return 'sqlite';
  if (rawKey.includes('oracle')) return 'oracle';
  if (rawKey.includes('clickhouse')) return 'clickhouse';
  return undefined;
};
