import { expect, test } from 'vitest';

import { MAX_EXECUTE_SQL_BYTES, parseDbExecuteRequest, parseDbhubToolEnvelope } from './db-execute.js';

test('a request needs an alias, SQL and a valid version', () => {
  expect(parseDbExecuteRequest({ alias: 'orders', sql: 'SELECT 1', dbhubVersion: 'latest' }))
    .toEqual({ ok: true, value: { alias: 'orders', sql: 'SELECT 1', dbhubVersion: 'latest' } });
  expect(parseDbExecuteRequest({ alias: '../x', sql: 'SELECT 1' }).ok).toBe(false);
  expect(parseDbExecuteRequest({ alias: 'orders', sql: '   ' }).ok).toBe(false);
  expect(parseDbExecuteRequest({ alias: 'orders', sql: 'x'.repeat(MAX_EXECUTE_SQL_BYTES + 1) }).ok).toBe(false);
  expect(parseDbExecuteRequest({ alias: 'orders', sql: 'SELECT 1', dbhubVersion: '1;bad' }).ok).toBe(false);
});

test('a success envelope yields statements', () => {
  const text = JSON.stringify({
    success: true,
    data: { statements: [{ sql: 'SELECT 1', rows: [{ n: 1 }], count: 1 }], source_id: 'default' },
  });
  expect(parseDbhubToolEnvelope(text, false)).toEqual({
    ok: true,
    statements: [{ sql: 'SELECT 1', rows: [{ n: 1 }], count: 1 }],
  });
});

test('an error envelope keeps the dbhub code', () => {
  const text = JSON.stringify({ success: false, error: 'Read-only mode is enabled.', code: 'READONLY_VIOLATION' });
  expect(parseDbhubToolEnvelope(text, true)).toEqual({
    ok: false, kind: 'tool', error: 'Read-only mode is enabled.', code: 'READONLY_VIOLATION',
  });
});

test('unparseable output becomes a tool error with its text', () => {
  expect(parseDbhubToolEnvelope('not json', false)).toEqual({ ok: false, kind: 'tool', error: 'not json' });
});

test('a missing binding is rejected before any process starts', async () => {
  const { executeDbSql } = await import('./db-execute.js');
  const result = await executeDbSql({ directory: process.cwd(), alias: 'missing', sql: 'SELECT 1', dbhubVersion: '' });
  expect(result).toEqual({ ok: false, kind: 'request', error: 'That database binding does not exist' });
});

test('a relative directory is rejected', async () => {
  const { executeDbSql } = await import('./db-execute.js');
  const result = await executeDbSql({ directory: '.', alias: 'orders', sql: 'SELECT 1', dbhubVersion: '' });
  expect(result.ok).toBe(false);
});


test('an error envelope and raw output are truncated to the error budget', () => {
  const long = 'e'.repeat(900);
  const envelope = parseDbhubToolEnvelope(JSON.stringify({ success: false, error: long }), true);
  expect(envelope.ok).toBe(false);
  if (!envelope.ok) {
    expect(envelope.error.length).toBeLessThanOrEqual(500);
    expect(envelope.error.startsWith('eee')).toBe(true);
  }
  const raw = parseDbhubToolEnvelope(long, false);
  expect(raw.ok).toBe(false);
  if (!raw.ok) expect(raw.error.length).toBeLessThanOrEqual(500);
});
