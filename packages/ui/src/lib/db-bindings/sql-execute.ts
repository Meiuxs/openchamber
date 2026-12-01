export const SQL_DISPLAY_ROW_LIMIT = 200;
export const SQL_CONTEXT_MAX_CHARS = 6000;
export const SQL_SUMMARY_MAX_CHARS = 80;

const SQL_LANGUAGES = new Set(['sql', 'mysql', 'postgres', 'postgresql']);

export interface SqlStatementResult {
  sql?: string;
  rows: Record<string, unknown>[];
  count: number;
  truncated?: boolean;
}

export type SqlExecutionResult =
  | { ok: true; statements: SqlStatementResult[]; messages: string[] }
  | { ok: false; error: string; code?: string };

export const isSqlLanguage = (language: string): boolean =>
  SQL_LANGUAGES.has(language.trim().toLowerCase());

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseStatements = (value: unknown): SqlStatementResult[] => {
  if (!Array.isArray(value)) return [];
  return value.filter(isRecord).map((entry) => {
    const rows = Array.isArray(entry.rows) ? entry.rows.filter(isRecord) : [];
    const count = typeof entry.count === 'number' && Number.isFinite(entry.count) ? entry.count : rows.length;
    const statement: SqlStatementResult = { rows, count };
    if (typeof entry.sql === 'string') statement.sql = entry.sql;
    if (entry.truncated === true) statement.truncated = true;
    return statement;
  });
};

export const parseSqlExecuteResponse = (payload: unknown): SqlExecutionResult => {
  if (!isRecord(payload)) return { ok: false, error: 'The database returned an unreadable result' };
  if (payload.ok === false) {
    const error = typeof payload.error === 'string' && payload.error.trim() !== ''
      ? payload.error
      : 'The SQL statement failed';
    return typeof payload.code === 'string'
      ? { ok: false, error, code: payload.code }
      : { ok: false, error };
  }
  if (payload.ok !== true) return { ok: false, error: 'The database returned an unreadable result' };
  const messages = Array.isArray(payload.messages)
    ? payload.messages.filter((message): message is string => typeof message === 'string')
    : [];
  return { ok: true, statements: parseStatements(payload.statements), messages };
};

export const sqlSummaryOf = (sql: string, max = SQL_SUMMARY_MAX_CHARS): string => {
  const flat = sql.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

const columnsOf = (rows: readonly Record<string, unknown>[]): string[] => {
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

export const sqlColumnsOf = columnsOf;

const textOf = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
};

export const sqlCellText = textOf;

const csvFieldOf = (value: unknown): string => {
  const text = textOf(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export const sqlResultToCsv = (statement: SqlStatementResult): string => {
  const columns = columnsOf(statement.rows);
  if (columns.length === 0) return '';
  const lines = [columns.map(csvFieldOf).join(',')];
  for (const row of statement.rows) {
    lines.push(columns.map((column) => csvFieldOf(row[column])).join(','));
  }
  return lines.join('\n');
};

const markdownCellOf = (value: unknown): string => textOf(value).replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');

export const sqlResultToMarkdown = (
  result: Extract<SqlExecutionResult, { ok: true }>,
  statement?: SqlStatementResult,
): string => {
  const statements = statement ? [statement] : result.statements;
  const withHeadings = statements.length > 1;
  const sections = statements.map((entry, index) => {
    const lines: string[] = [];
    if (withHeadings) lines.push(`### ${index + 1}. ${sqlSummaryOf(entry.sql ?? '')}`, '');
    if (entry.sql) lines.push('```sql', entry.sql, '```', '');
    const columns = columnsOf(entry.rows);
    if (columns.length > 0) {
      lines.push(`| ${columns.map(markdownCellOf).join(' | ')} |`);
      lines.push(`| ${columns.map(() => '---').join(' | ')} |`);
      for (const row of entry.rows) {
        lines.push(`| ${columns.map((column) => markdownCellOf(row[column])).join(' | ')} |`);
      }
      lines.push('');
    }
    return lines.join('\n').trimEnd();
  });
  const body = sections.filter((section) => section !== '').join('\n\n');
  const messages = result.messages.map((message) => `> ${message.replace(/\r?\n/g, ' ')}`).join('\n');
  return [body, messages].filter((part) => part !== '').join('\n\n');
};

export const sqlResultToJson = (
  result: Extract<SqlExecutionResult, { ok: true }>,
  statement?: SqlStatementResult,
): string => JSON.stringify(
  statement ? statement : { statements: result.statements, messages: result.messages },
  null,
  2,
);

export const truncateSqlContext = (text: string, max = SQL_CONTEXT_MAX_CHARS): string =>
  text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;

export const formatSqlContext = (input: {
  template: string;
  binding: string;
  mode: string;
  sql: string;
  result: string;
}): string => truncateSqlContext(
  input.template
    .replaceAll('{binding}', input.binding)
    .replaceAll('{mode}', input.mode)
    .replaceAll('{sql}', input.sql)
    .replaceAll('{result}', input.result),
);

const hashSql = (sql: string): string => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < sql.length; index += 1) {
    hash ^= sql.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
};

export const sqlResultKey = (sessionId: string, messageId: string, sql: string): string =>
  `${sessionId}:${messageId}:${hashSql(sql)}`;
