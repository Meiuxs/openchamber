import { describe, expect, test } from 'bun:test';

import {
  SQL_CONTEXT_MAX_CHARS,
  formatSqlContext,
  isSqlLanguage,
  parseSqlExecuteResponse,
  sqlResultKey,
  sqlResultToCsv,
  sqlResultToJson,
  sqlResultToMarkdown,
  sqlSummaryOf,
  truncateSqlContext,
  type SqlExecutionResult,
  type SqlStatementResult,
} from './sql-execute';

const okResult = (statements: SqlStatementResult[], messages: string[] = []): Extract<SqlExecutionResult, { ok: true }> => ({
  ok: true,
  statements,
  messages,
});

describe('isSqlLanguage', () => {
  test('recognizes SQL fences in any casing', () => {
    expect(isSqlLanguage('sql')).toBe(true);
    expect(isSqlLanguage('MySQL')).toBe(true);
    expect(isSqlLanguage('Postgres')).toBe(true);
    expect(isSqlLanguage('PostgreSQL')).toBe(true);
    expect(isSqlLanguage('bash')).toBe(false);
    expect(isSqlLanguage('diff')).toBe(false);
  });
});

describe('parseSqlExecuteResponse', () => {
  test('accepts the success shape and defaults missing fields', () => {
    const result = parseSqlExecuteResponse({
      ok: true,
      statements: [{ sql: 'SELECT 1', rows: [{ n: 1 }], count: 1 }],
      messages: ['done'],
    });
    expect(result).toEqual({
      ok: true,
      statements: [{ sql: 'SELECT 1', rows: [{ n: 1 }], count: 1 }],
      messages: ['done'],
    });
  });

  test('keeps the failure code', () => {
    expect(parseSqlExecuteResponse({ ok: false, error: 'denied', code: 'READONLY_VIOLATION' })).toEqual({
      ok: false,
      error: 'denied',
      code: 'READONLY_VIOLATION',
    });
  });

  test('rejects payloads that are not results', () => {
    expect(parseSqlExecuteResponse(null).ok).toBe(false);
    expect(parseSqlExecuteResponse('nope').ok).toBe(false);
    expect(parseSqlExecuteResponse({ statements: [] }).ok).toBe(false);
  });

  test('filters rows that are not records and falls back to their count', () => {
    const result = parseSqlExecuteResponse({ ok: true, statements: [{ rows: [{ a: 1 }, 7] }] });
    expect(result).toEqual({ ok: true, statements: [{ rows: [{ a: 1 }], count: 1 }], messages: [] });
  });
});

describe('copy formats', () => {
  test('CSV quotes commas, quotes and newlines', () => {
    expect(sqlResultToCsv({ rows: [{ a: 'x,y', b: 'he said "hi"' }], count: 1 }))
      .toBe('a,b\n"x,y","he said ""hi"""');
    expect(sqlResultToCsv({ rows: [{ a: 'line1\nline2' }], count: 1 })).toBe('a\n"line1\nline2"');
  });

  test('CSV keeps null empty and serializes objects', () => {
    expect(sqlResultToCsv({ rows: [{ a: null, b: undefined, c: { x: 1 } }], count: 1 }))
      .toBe('a,b,c\n,,"{""x"":1}"');
  });

  test('CSV takes the union of row keys in first-seen order', () => {
    expect(sqlResultToCsv({ rows: [{ a: 1 }, { b: 2 }], count: 2 })).toBe('a,b\n1,\n,2');
  });

  test('Markdown escapes pipes and collapses newlines', () => {
    const statement: SqlStatementResult = {
      sql: 'SELECT a, b FROM t',
      rows: [{ a: 'x|y', b: 'line1\nline2' }],
      count: 1,
    };
    expect(sqlResultToMarkdown(okResult([statement]))).toBe(
      ['```sql', 'SELECT a, b FROM t', '```', '', '| a | b |', '| --- | --- |', '| x\\|y | line1<br>line2 |'].join('\n'),
    );
  });

  test('Markdown numbers every statement when the result has several', () => {
    const markdown = sqlResultToMarkdown(okResult([
      { sql: 'SELECT 1', rows: [{ n: 1 }], count: 1 },
      { sql: 'SELECT 2', rows: [{ n: 2 }], count: 1 },
    ]));
    expect(markdown).toContain('### 1. SELECT 1');
    expect(markdown).toContain('### 2. SELECT 2');
  });

  test('JSON copies the whole result or one statement', () => {
    const statement: SqlStatementResult = { sql: 'SELECT 1', rows: [{ n: 1 }], count: 1 };
    expect(JSON.parse(sqlResultToJson(okResult([statement], ['hi'])))).toEqual({
      statements: [statement],
      messages: ['hi'],
    });
    expect(JSON.parse(sqlResultToJson(okResult([statement]), statement))).toEqual(statement);
  });
});

describe('AI context', () => {
  test('substitutes every placeholder and truncates to the cap', () => {
    const text = formatSqlContext({
      template: '{binding}|{mode}|{sql}|{result}',
      binding: 'orders',
      mode: 'readonly',
      sql: 'SELECT 1',
      result: 'n\n1',
    });
    expect(text).toBe('orders|readonly|SELECT 1|n\n1');
    const long = truncateSqlContext('x'.repeat(SQL_CONTEXT_MAX_CHARS + 10));
    expect(long.length).toBe(SQL_CONTEXT_MAX_CHARS);
    expect(long.endsWith('…')).toBe(true);
  });

  test('leaves placeholders and replacement patterns inside values untouched', () => {
    const text = formatSqlContext({
      template: '{sql}\n{result}',
      binding: 'orders',
      mode: 'readonly',
      sql: "SELECT '{result}' AS literal",
      result: 'value $& and {binding} and $1',
    });
    expect(text).toBe("SELECT '{result}' AS literal\nvalue $& and {binding} and $1");
  });
});

describe('result keys', () => {
  test('are stable per session, message, binding and SQL', () => {
    const key = sqlResultKey('ses_1', 'msg_1', 'dbhub-orders:ro', 'SELECT 1');
    expect(sqlResultKey('ses_1', 'msg_1', 'dbhub-orders:ro', 'SELECT 1')).toBe(key);
    expect(sqlResultKey('ses_1', 'msg_1', 'dbhub-orders:ro', 'SELECT 2')).not.toBe(key);
    expect(sqlResultKey('ses_2', 'msg_1', 'dbhub-orders:ro', 'SELECT 1')).not.toBe(key);
    expect(sqlResultKey('ses_1', 'msg_2', 'dbhub-orders:ro', 'SELECT 1')).not.toBe(key);
    expect(sqlResultKey('ses_1', 'msg_1', 'dbhub-billing:ro', 'SELECT 1')).not.toBe(key);
    expect(sqlResultKey('ses_1', 'msg_1', 'dbhub-orders:rw', 'SELECT 1')).not.toBe(key);
  });

  test('summaries stay on one line and under their cap', () => {
    expect(sqlSummaryOf('SELECT\n  a\nFROM t')).toBe('SELECT a FROM t');
    expect(sqlSummaryOf('x'.repeat(100)).length).toBe(80);
  });
});
