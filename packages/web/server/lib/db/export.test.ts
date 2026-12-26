import { describe, expect, test } from 'vitest';

import type { JsonObject } from '../shared/json-values.js';
import {
  columnsOfRows,
  csvFieldOf,
  csvOfRows,
  jsonExportOf,
  safeExportBase,
} from './export.js';

interface JsonExportPayload {
  source: string;
  exportedAt: string;
  statements: JsonObject[];
}

describe('columnsOfRows', () => {
  test('unions columns in first-seen order', () => {
    expect(columnsOfRows([
      { id: 1, name: 'a' },
      { name: 'b', email: 'c@example.com' },
      { id: 2, role: 'admin' },
    ])).toEqual(['id', 'name', 'email', 'role']);
  });

  test('returns an empty list for no rows', () => {
    expect(columnsOfRows([])).toEqual([]);
    expect(columnsOfRows([{}, {}])).toEqual([]);
  });
});

describe('csvFieldOf', () => {
  test('renders null, undefined, primitives and JSON values', () => {
    expect(csvFieldOf(null)).toBe('');
    expect(csvFieldOf(undefined)).toBe('');
    expect(csvFieldOf(0)).toBe('0');
    expect(csvFieldOf(false)).toBe('false');
    expect(csvFieldOf('plain')).toBe('plain');
    expect(csvFieldOf([1, 2])).toBe('"[1,2]"');
    expect(csvFieldOf({ a: 1 })).toBe('"{""a"":1}"');
  });

  test('quotes fields containing comma, quote, CR or LF per RFC 4180', () => {
    expect(csvFieldOf('a,b')).toBe('"a,b"');
    expect(csvFieldOf('a"b')).toBe('"a""b"');
    expect(csvFieldOf('a\nb')).toBe('"a\nb"');
    expect(csvFieldOf('a\rb')).toBe('"a\rb"');
    expect(csvFieldOf('a "b", c')).toBe('"a ""b"", c"');
  });
});

describe('csvOfRows', () => {
  test('returns an empty string for no rows', () => {
    expect(csvOfRows([])).toBe('');
    expect(csvOfRows([{}])).toBe('');
  });

  test('emits header and rows joined with CRLF without BOM or trailing newline', () => {
    const csv = csvOfRows([
      { id: 1, note: 'a,b' },
      { id: 2, note: 'say "hi"\nnow' },
    ]);
    expect(csv).toBe([
      'id,note',
      '1,"a,b"',
      '2,"say ""hi""\nnow"',
    ].join('\r\n'));
    expect(csv.startsWith('\uFEFF')).toBe(false);
    expect(csv.endsWith('\r\n')).toBe(false);
    expect(csv).not.toContain('\r\r');
  });

  test('fills missing columns with empty fields and quotes header names when needed', () => {
    const csv = csvOfRows([
      { 'first,name': 'x' },
      { other: 'y' },
    ]);
    expect(csv).toBe(['"first,name",other', 'x,', ',y'].join('\r\n'));
  });
});

describe('jsonExportOf', () => {
  test('serializes source, statements and timestamp without extra connection fields', () => {
    const exportedAt = '2026-12-26T00:00:00.000Z';
    const raw = jsonExportOf({
      source: 'dbh_abc123',
      statements: [
        { sql: 'SELECT 1', rows: [{ value: 1 }], count: 1 },
        { rows: [{ value: 2 }], count: 3 },
      ],
      exportedAt,
    });
    // SAFETY: jsonExportOf serializes this payload shape for the supplied input.
    const parsed = JSON.parse(raw) as JsonExportPayload;
    expect(Object.keys(parsed).sort()).toEqual(['exportedAt', 'source', 'statements']);
    expect(parsed.source).toBe('dbh_abc123');
    expect(parsed.exportedAt).toBe(exportedAt);
    expect(parsed.statements[0]).toEqual({
      sql: 'SELECT 1',
      rows: [{ value: 1 }],
      count: 1,
    });
    expect(parsed.statements[1]).toEqual({ rows: [{ value: 2 }], count: 3 });
    expect(Object.keys(parsed.statements[1] ?? {}).sort()).toEqual(['count', 'rows']);
    expect(raw).not.toMatch(/dsn|password|secret|host/i);
  });
});

describe('safeExportBase', () => {
  test('keeps a simple ASCII source id', () => {
    expect(safeExportBase('dbh_a1b2c3d4')).toBe('dbh_a1b2c3d4');
    expect(safeExportBase('orders-prod')).toBe('orders-prod');
  });

  test('removes path traversal and separators', () => {
    for (const input of ['../../etc/passwd', '..\\..\\windows\\system32', 'a/b/c', '..', '../']) {
      const result = safeExportBase(input);
      expect(result.length, input).toBeGreaterThan(0);
      expect(result).not.toContain('..');
      expect(result).not.toContain('/');
      expect(result).not.toContain('\\');
      expect(/^[A-Za-z0-9._-]+$/.test(result), input).toBe(true);
    }
  });

  test('strips control characters and non-ASCII text', () => {
    const result = safeExportBase('db\u0000\u0001\n\r\t\u007f中文');
    expect(/^[A-Za-z0-9._-]+$/.test(result)).toBe(true);
    expect([...result].every((char) => { const code = char.charCodeAt(0); return code > 0x1f && code !== 0x7f; })).toBe(true);
  });

  test('falls back to db when nothing usable remains', () => {
    expect(safeExportBase('')).toBe('db');
    expect(safeExportBase('...')).toBe('db');
    expect(safeExportBase('\u0000\n')).toBe('db');
    expect(safeExportBase('😀😀')).toBe('db');
  });

  test('caps the base at 60 characters with a unique hash suffix when truncated', () => {
    const longA = `${'a'.repeat(90)}-first`;
    const longB = `${'a'.repeat(90)}-second`;
    const baseA = safeExportBase(longA);
    const baseB = safeExportBase(longB);

    expect(baseA.length).toBeLessThanOrEqual(60);
    expect(baseB.length).toBeLessThanOrEqual(60);
    expect(baseA).not.toBe(baseB);
    expect(baseA).toBe(safeExportBase(longA));
    expect(baseA).not.toContain('..');
    expect(/^[A-Za-z0-9._-]+$/.test(baseA)).toBe(true);
    expect(baseA).toMatch(/-[0-9a-f]{8}$/);
  });
});
