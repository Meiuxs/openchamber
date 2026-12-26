import { isBoolean, isString } from '../shared/guards.js';
import { isNumber } from '../shared/object-guards.js';
import { parseJsonFileText, stripByteOrderMark, type JsonValue } from '../shared/json-values.js';
import { MAX_QUERY_TIMEOUT_SECONDS } from './types.js';

export type TomlScalar = string | boolean | number;

interface TomlTable {
  path: string;
  values: Record<string, TomlScalar>;
}

const stripTomlComment = (line: string): string => {
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (char === "'") quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === '#') return line.slice(0, index);
  }
  return line;
};

const parseTomlScalar = (raw: string): TomlScalar | null => {
  const value = raw.trim();
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    try {
      const parsed: JsonValue = parseJsonFileText(value);
      return isString(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1);
  }
  if (/^[+-]?\d+$/.test(value)) {
    const number = Number(value);
    return Number.isSafeInteger(number) ? number : null;
  }
  return null;
};

const parseTomlTables = (text: string): TomlTable[] => {
  const tables: TomlTable[] = [];
  let current: TomlTable | null = null;
  for (const rawLine of stripByteOrderMark(text).split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (line === '') continue;
    const arrayHeader = /^\[\[\s*([A-Za-z0-9_.-]+)\s*\]\]$/.exec(line);
    if (arrayHeader?.[1]) {
      current = { path: arrayHeader[1], values: {} };
      tables.push(current);
      continue;
    }
    const tableHeader = /^\[\s*([A-Za-z0-9_.-]+)\s*\]$/.exec(line);
    if (tableHeader?.[1]) {
      current = { path: tableHeader[1], values: {} };
      tables.push(current);
      continue;
    }
    if (!current) continue;
    const assignment = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/.exec(line);
    if (!assignment?.[1] || assignment[2] === undefined) continue;
    const value = parseTomlScalar(assignment[2]);
    if (value !== null) current.values[assignment[1]] = value;
  }
  return tables;
};

export interface LegacyTomlData {
  dsn: string | null;
  ssh: Record<string, TomlScalar>;
  readonly: boolean | null;
  maxRows: number | null;
  queryTimeout: number | null;
  sslRootCert?: string;
  sslCert?: string;
  sslKey?: string;
}

export const parseLegacyToml = (text: string): LegacyTomlData => {
  const tables = parseTomlTables(text);
  const sourceTables = tables.filter((table) => table.path === 'sources' || table.path.startsWith('sources.'));
  const source = sourceTables.find((table) => isString(table.values.dsn) && table.values.dsn.trim() !== '') ?? null;
  const toolTables = tables.filter((table) => table.path === 'tools' || table.path.startsWith('tools.'));
  const executeTool = toolTables.find((table) => table.values.name === 'execute_sql') ?? null;
  const toolReadonly = executeTool?.values.readonly;
  const readonly = isBoolean(toolReadonly) ? toolReadonly : null;
  const rawMaxRows = executeTool?.values.max_rows ?? source?.values.max_rows;
  const maxRows = isNumber(rawMaxRows) && Number.isInteger(rawMaxRows) && rawMaxRows >= 0 ? rawMaxRows : null;
  const rawTimeout = executeTool?.values.query_timeout ?? source?.values.query_timeout;
  const queryTimeout = isNumber(rawTimeout)
    && Number.isInteger(rawTimeout)
    && rawTimeout >= 1
    && rawTimeout <= MAX_QUERY_TIMEOUT_SECONDS
    ? rawTimeout
    : null;
  const ssh: Record<string, TomlScalar> = {};
  if (source) {
    for (const [key, value] of Object.entries(source.values)) {
      if (key.startsWith('ssh_')) ssh[key] = value;
    }
  }
  const sourceDsn = source?.values.dsn;
  const result: LegacyTomlData = {
    dsn: isString(sourceDsn) ? sourceDsn : null,
    ssh,
    readonly,
    maxRows,
    queryTimeout,
  };
  const rootCert = stringValueOf(source?.values.sslrootcert);
  const cert = stringValueOf(source?.values.sslcert);
  const key = stringValueOf(source?.values.sslkey);
  if (rootCert !== '') result.sslRootCert = rootCert;
  if (cert !== '') result.sslCert = cert;
  if (key !== '') result.sslKey = key;
  return result;
};

export const stringValueOf = (value: TomlScalar | undefined): string => (
  isString(value) ? value.trim() : ''
);

