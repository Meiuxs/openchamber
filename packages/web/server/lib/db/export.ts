import { isBoolean, isRecord, isString } from '../shared/guards.js';
import { isNumber } from '../shared/object-guards.js';
import type { JsonObject, JsonValue } from '../shared/json-values.js';

export type ExportStatement = {
  sql?: string;
  rows: JsonObject[];
  count: number;
};

const MAX_EXPORT_BASE_LENGTH = 60;

export const columnsOfRows = (rows: readonly JsonObject[]): string[] => {
  const columns: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (seen.has(key)) continue;
      seen.add(key);
      columns.push(key);
    }
  }
  return columns;
};

export const csvFieldOf = (value: JsonValue | undefined): string => {
  let field: string;
  if (value === null || value === undefined) {
    field = '';
  } else if (Array.isArray(value) || isRecord(value)) {
    field = JSON.stringify(value) ?? '';
  } else if (isString(value)) {
    field = value;
  } else if (isNumber(value) || isBoolean(value)) {
    field = String(value);
  } else {
    field = '';
  }
  if (/[",\r\n]/.test(field)) {
    return `"${field.replace(/"/g, '""')}"`;
  }
  return field;
};

export const csvOfRows = (rows: readonly JsonObject[]): string => {
  if (rows.length === 0) return '';
  const columns = columnsOfRows(rows);
  if (columns.length === 0) return '';

  const lines: string[] = [columns.map((column) => csvFieldOf(column)).join(',')];
  for (const row of rows) {
    lines.push(columns.map((column) => csvFieldOf(row[column])).join(','));
  }
  return lines.join('\r\n');
};

export const jsonExportOf = (input: {
  source: string;
  statements: readonly ExportStatement[];
  exportedAt: string;
}): string => {
  const payload = {
    source: input.source,
    statements: input.statements.map((statement) => {
      const entry: ExportStatement = {
        rows: statement.rows,
        count: statement.count,
      };
      if (statement.sql !== undefined) entry.sql = statement.sql;
      return entry;
    }),
    exportedAt: input.exportedAt,
  };
  return JSON.stringify(payload, null, 2);
};

const shortHash = (value: string): string => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
};

export const safeExportBase = (sourceId: string): string => {
  const raw = isString(sourceId) ? sourceId : '';
  let base = raw
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._-]+/, '')
    .replace(/[._-]+$/, '');
  if (base.length === 0) base = 'db';
  if (base.length <= MAX_EXPORT_BASE_LENGTH) return base;

  const hash = shortHash(raw);
  const keep = MAX_EXPORT_BASE_LENGTH - hash.length - 1;
  let prefix = base.slice(0, keep).replace(/[._-]+$/, '');
  if (prefix.length === 0) prefix = 'db';
  return `${prefix}-${hash}`;
};
