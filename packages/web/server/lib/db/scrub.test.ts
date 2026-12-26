import { describe, expect, test } from 'vitest';

import {
  collapseUrlUserinfo,
  diagnosticTail,
  scrubDbhubOutput,
  scrubSecrets,
  scrubText,
  summarizeDbhubError,
} from './scrub.js';

describe('collapseUrlUserinfo', () => {
  test('collapses user:password and user-only userinfo', () => {
    expect(collapseUrlUserinfo('postgres://app:s3cret@db.internal:5432/orders'))
      .toBe('postgres://****:****@db.internal:5432/orders');
    expect(collapseUrlUserinfo('mysql://app@db.internal/orders'))
      .toBe('mysql://****:****@db.internal/orders');
    expect(collapseUrlUserinfo('jdbc:mysql://app:s3cret@db.internal:3306/orders'))
      .toBe('jdbc:mysql://****:****@db.internal:3306/orders');
    expect(collapseUrlUserinfo('mariadb://u:p@h/db?ssl=true'))
      .toBe('mariadb://****:****@h/db?ssl=true');
  });

  test('leaves non-URL text and URLs without userinfo untouched', () => {
    expect(collapseUrlUserinfo('user:pass@host is not a URL')).toBe('user:pass@host is not a URL');
    expect(collapseUrlUserinfo('mail app@example.com')).toBe('mail app@example.com');
    expect(collapseUrlUserinfo('https://example.com/a/b@c')).toBe('https://example.com/a/b@c');
    expect(collapseUrlUserinfo('postgres://db.internal:5432/orders'))
      .toBe('postgres://db.internal:5432/orders');
    expect(collapseUrlUserinfo('')).toBe('');
  });

  test('collapses multiple URLs in one string', () => {
    expect(collapseUrlUserinfo('a postgres://u1:p1@h1/db b mysql://u2@h2/db'))
      .toBe('a postgres://****:****@h1/db b mysql://****:****@h2/db');
  });
});

describe('scrubSecrets', () => {
  test('replaces standalone tokens and keeps substrings intact', () => {
    const secret = 'hunter2';
    const text = 'value hunter2; myhunter2; hunter2x; x-hunter2; /hunter2; hunter2@host';
    const scrubbed = scrubSecrets(text, [secret]);
    expect(scrubbed).toBe('value ****; myhunter2; hunter2x; x-hunter2; /hunter2; hunter2@host');
  });

  test('replaces the URI-encoded form of a secret', () => {
    const secret = 'p@ss/word';
    const encoded = encodeURIComponent(secret);
    const text = `raw ${secret} encoded ${encoded} plain`;
    expect(scrubSecrets(text, [secret])).toBe('raw **** encoded **** plain');
  });

  test('a one-character secret does not corrupt words and URL userinfo still collapses', () => {
    const text = 'max index x-path mysql://u:x@host/db x';
    expect(scrubSecrets(text, ['x'])).toBe('max index x-path mysql://****:****@host/db ****');
  });

  test('is safe with empty or missing secrets and ignores empty secret values', () => {
    expect(scrubSecrets('SELECT 1', [])).toBe('SELECT 1');
    expect(scrubSecrets('SELECT 1', ['', '   '])).toBe('SELECT 1');
    expect(scrubSecrets('postgres://u:p@h/db', [])).toBe('postgres://****:****@h/db');
  });

  test('treats regex metacharacters in secrets literally', () => {
    const secret = 'a.b+c(d)?';
    expect(scrubSecrets(`before ${secret} after aXb+c(d)?`, [secret]))
      .toBe('before **** after aXb+c(d)?');
  });

  test('replaces longer secrets before shorter prefixes', () => {
    expect(scrubSecrets('abc123', ['abc', 'abc123'])).toBe('****');
  });
});

describe('scrubText', () => {
  test('combines URL userinfo collapse and known-secret scrubbing', () => {
    const text = 'dsn=postgres://app:s3cret@db.internal:5432/orders password s3cret';
    expect(scrubText(text, ['s3cret']))
      .toBe('dsn=postgres://****:****@db.internal:5432/orders password ****');
  });

  test('keeps unrelated text untouched', () => {
    const text = 'OPENCHAMBER_DB_DSN=${OPENCHAMBER_DB_DSN} host db.internal';
    expect(scrubText(text, ['s3cret'])).toBe(text);
  });

  test('redacts env-style assignments only through known secrets', () => {
    expect(scrubText('OPENCHAMBER_DB_PASSWORD=s3cret path=/tmp/x', ['s3cret']))
      .toBe('OPENCHAMBER_DB_PASSWORD=**** path=/tmp/x');
  });
});

describe('diagnosticTail', () => {
  test('returns empty for empty or blank input', () => {
    expect(diagnosticTail('')).toBe('');
    expect(diagnosticTail('   \n\t\n')).toBe('');
  });

  test('normalizes CR, trims trailing spaces, drops stack frames', () => {
    const raw = [
      'Error: connect ECONNREFUSED 10.0.0.9:3306   ',
      '    at Connection.connect (C:\\app\\node_modules\\mysql2\\lib\\connection.js:80:16)',
      '    at listOnTimeout (node:internal/timers:581:17)',
      '    C:\\app\\dist\\dbhub.cjs:12:34)',
      'more detail   ',
      'C:\\app\\dist\\dbhub.mjs:4:5',
    ].join('\r\n');
    expect(diagnosticTail(raw)).toBe('Error: connect ECONNREFUSED 10.0.0.9:3306\nmore detail');
  });

  test('trims surrounding blank lines and collapses blank runs', () => {
    const raw = '\n\nfirst\n\n\n\nsecond\n   \nthird\n\n';
    expect(diagnosticTail(raw)).toBe('first\n\nsecond\n\nthird');
  });

  test('cuts from the front on a line boundary with an ellipsis', () => {
    const lines = Array.from({ length: 20 }, (_, index) => `line-${index}-${'x'.repeat(10)}`);
    const raw = lines.join('\n');
    const out = diagnosticTail(raw, 80);
    expect(out.length).toBeLessThanOrEqual(80);
    expect(out.startsWith('…')).toBe(true);
    const tail = out.slice(1);
    expect(lines).toContain(tail.split('\n')[0]);
    expect(raw.endsWith(tail)).toBe(true);
  });

  test('defaults to 600 characters', () => {
    const raw = Array.from({ length: 200 }, (_, index) => `row ${index}`).join('\n');
    const out = diagnosticTail(raw);
    expect(out.length).toBeLessThanOrEqual(600);
    expect(out.startsWith('…')).toBe(true);
  });

  test('hard-cuts a single long line that has no newline', () => {
    const out = diagnosticTail('a'.repeat(1000), 50);
    expect(out.length).toBe(50);
    expect(out).toBe(`…${'a'.repeat(49)}`);
  });
});

describe('summarizeDbhubError', () => {
  test('returns empty for blank input', () => {
    expect(summarizeDbhubError('')).toBe('');
    expect(summarizeDbhubError('   ')).toBe('');
  });

  test('extracts sqlMessage from JSON and plain text', () => {
    expect(summarizeDbhubError('{"code":"ER_ACCESS_DENIED_ERROR","sqlMessage":"Access denied for user"}\n    at x.js:1:1'))
      .toBe('Access denied for user');
    expect(summarizeDbhubError("sqlMessage: 'Table orders does not exist'")).toBe('Table orders does not exist');
  });

  test('extracts the Failed to connect cause', () => {
    const raw = [
      'Connecting to 1 database source(s)...',
      'Failed to connect to MySQL database: Error: connect ECONNREFUSED 10.0.0.9:3306',
      '    at Connection.connect (connection.js:80:16)',
    ].join('\n');
    expect(summarizeDbhubError(raw)).toBe(
      'Failed to connect to MySQL database: Error: connect ECONNREFUSED 10.0.0.9:3306',
    );
  });

  test('extracts the text after an Error: prefix', () => {
    const raw = 'starting dbhub\n    at boot (index.js:1:1)\nError: spawn npx ENOENT\n';
    expect(summarizeDbhubError(raw)).toBe('spawn npx ENOENT');
  });

  test('extracts JSON envelope error values', () => {
    expect(summarizeDbhubError('{"success":false,"error":"Failed to connect to PostgreSQL database: timeout","code":"X"}'))
      .toBe('Failed to connect to PostgreSQL database: timeout');
  });

  test('falls back to a collapsed tail capped at 300 characters', () => {
    const raw = 'prefix   ' + 'word '.repeat(100);
    const out = summarizeDbhubError(raw);
    expect(out.length).toBeLessThanOrEqual(300);
    expect(out).not.toContain('\n');
    expect(out).not.toContain('  ');
    expect(out.endsWith('word word word word')).toBe(true);
    expect(out.startsWith('…')).toBe(true);
  });
});

describe('scrubDbhubOutput', () => {
  test('scrubs secrets and userinfo before taking the diagnostic tail', () => {
    const raw = [
      'Failed to connect to postgres://app:s3cret@db.internal:5432/orders',
      '    at Connection.connect (connection.js:80:16)',
      'password s3cret rejected',
    ].join('\r\n');
    expect(scrubDbhubOutput(raw, ['s3cret'])).toBe([
      'Failed to connect to postgres://****:****@db.internal:5432/orders',
      'password **** rejected',
    ].join('\n'));
  });
});
