import { describe, expect, test } from 'vitest';

import { classifySql, sqlSummary, statementKeywords } from './classifier.js';

describe('classifySql allowlist', () => {
  test('read keywords are reads', () => {
    expect(classifySql('SELECT 1')).toBe('read');
    expect(classifySql('  select * from t  ')).toBe('read');
    expect(classifySql('SHOW TABLES')).toBe('read');
    expect(classifySql('DESCRIBE t')).toBe('read');
    expect(classifySql('DESC t')).toBe('read');
    expect(classifySql('EXPLAIN SELECT 1')).toBe('read');
    expect(classifySql('VALUES (1, 2)')).toBe('read');
    expect(classifySql('TABLE t')).toBe('read');
    expect(classifySql('PRAGMA table_info(t)')).toBe('read');
  });

  test('write keywords are writes', () => {
    for (const sql of [
      'INSERT INTO t VALUES (1)',
      'UPDATE t SET x = 1',
      'DELETE FROM t',
      'DROP TABLE t',
      'ALTER TABLE t ADD COLUMN c INT',
      'CREATE TABLE t (id INT)',
      'TRUNCATE TABLE t',
      'REPLACE INTO t VALUES (1)',
      'GRANT ALL ON t TO u',
      'CALL proc()',
      'SET @x = 1',
      'MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE',
    ]) {
      expect(classifySql(sql), sql).toBe('write');
    }
  });

  test('empty and comment-only input is read', () => {
    expect(classifySql('')).toBe('read');
    expect(classifySql('   \n\t ')).toBe('read');
    expect(classifySql('-- just a comment')).toBe('read');
    expect(classifySql('# hash comment')).toBe('read');
    expect(classifySql('/* block comment */')).toBe('read');
    expect(classifySql(';;;')).toBe('read');
    expect(classifySql('-- a\n# b\n/* c */')).toBe('read');
  });
});

describe('classifySql comments', () => {
  test('normal comments are removed before classification', () => {
    expect(classifySql('-- DROP TABLE t\nSELECT 1')).toBe('read');
    expect(classifySql('# DELETE FROM t\nSELECT 1')).toBe('read');
    expect(classifySql('/* DROP TABLE t */ SELECT 1')).toBe('read');
    expect(classifySql('/* unterminated comment')).toBe('read');
    expect(classifySql('SELECT 1 -- trailing')).toBe('read');
    expect(classifySql('SELECT 1 /* ; DROP TABLE t */')).toBe('read');
  });

  test('a write behind a comment is still a write', () => {
    expect(classifySql('/* harmless */ DROP TABLE t')).toBe('write');
    expect(classifySql('SELECT 1 /* x */; DROP TABLE t')).toBe('write');
    expect(classifySql('SELECT 1 -- x\n; DELETE FROM t')).toBe('write');
  });

  test('MySQL executable comments participate in classification', () => {
    expect(classifySql('/*! DROP TABLE t */')).toBe('write');
    expect(classifySql('/*!50000 DROP TABLE t */')).toBe('write');
    expect(classifySql('/*!50000 SELECT 1 */')).toBe('read');
    expect(classifySql('/*! SELECT 1 */')).toBe('read');
    expect(classifySql('SELECT 1 /*! ; DROP TABLE t */')).toBe('write');
    expect(classifySql('/*!40101 SET @OLD = 1 */ SELECT 1')).toBe('write');
  });
});

describe('classifySql quoting and separators', () => {
  test('semicolons inside quoted literals do not split statements', () => {
    expect(classifySql("SELECT ';'")).toBe('read');
    expect(classifySql("SELECT '; DROP TABLE t'")).toBe('read');
    expect(classifySql('SELECT ";"')).toBe('read');
    expect(classifySql('SELECT `a;b` FROM t')).toBe('read');
  });

  test('escaped and doubled quotes stay inside the literal', () => {
    expect(classifySql("SELECT 'it\\'s; fine'")).toBe('read');
    expect(classifySql("SELECT 'it''s; fine'")).toBe('read');
    expect(classifySql('SELECT "a""b; c"')).toBe('read');
    expect(classifySql("SELECT 'it''s' ; SELECT 2")).toBe('read');
    expect(classifySql("SELECT 'it\\'s' ; DROP TABLE t")).toBe('write');
  });

  test('comment markers inside strings are not comments', () => {
    expect(classifySql("SELECT '-- not a comment'")).toBe('read');
    expect(classifySql("SELECT '# not a comment'")).toBe('read');
    expect(classifySql("SELECT '/* not a comment */'")).toBe('read');
  });

  test('unterminated quotes do not throw', () => {
    expect(() => classifySql("SELECT 'unterminated")).not.toThrow();
    expect(classifySql("SELECT 'unterminated")).toBe('read');
    expect(() => classifySql('SELECT "unterminated')).not.toThrow();
    expect(() => classifySql('SELECT `unterminated')).not.toThrow();
  });

  test('dollar-quoted strings hide separators', () => {
    expect(classifySql('SELECT $$; DROP TABLE t$$')).toBe('read');
    expect(classifySql('SELECT $tag$ ; $$ ; $tag$')).toBe('read');
    expect(classifySql('SELECT $$a$$; DELETE FROM t')).toBe('write');
    expect(classifySql('DO $$ BEGIN DELETE FROM t; END $$')).toBe('write');
    expect(() => classifySql('SELECT $tag$ unterminated')).not.toThrow();
  });
});

describe('classifySql multiple statements', () => {
  test('any write makes the whole input write', () => {
    expect(classifySql('SELECT 1; SELECT 2')).toBe('read');
    expect(classifySql(' SELECT 1 ; SHOW TABLES ; ')).toBe('read');
    expect(classifySql('SELECT 1; DELETE FROM t; SELECT 2')).toBe('write');
    expect(classifySql('DELETE FROM t; SELECT 1')).toBe('write');
    expect(classifySql('SELECT 1;; INSERT INTO t VALUES (1)')).toBe('write');
  });
});

describe('classifySql WITH', () => {
  test('WITH followed by SELECT is read', () => {
    expect(classifySql('WITH cte AS (SELECT 1) SELECT * FROM cte')).toBe('read');
    expect(classifySql('with cte as (select 1) select * from cte')).toBe('read');
    expect(classifySql('WITH cte (a) AS (SELECT 1) SELECT a FROM cte')).toBe('read');
    expect(classifySql('WITH a AS (SELECT 1), b AS (SELECT 2) SELECT * FROM a, b')).toBe('read');
    expect(classifySql(
      'WITH RECURSIVE t(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM t WHERE n < 10) SELECT * FROM t',
    )).toBe('read');
    expect(classifySql('WITH a AS MATERIALIZED (SELECT 1) SELECT * FROM a')).toBe('read');
    expect(classifySql('WITH a AS NOT MATERIALIZED (SELECT 1) SELECT * FROM a')).toBe('read');
    expect(classifySql("WITH a AS (SELECT '(;)') SELECT * FROM a")).toBe('read');
  });

  test('WITH followed by a write is write', () => {
    expect(classifySql('WITH cte AS (SELECT 1) DELETE FROM t')).toBe('write');
    expect(classifySql('WITH cte AS (SELECT 1) INSERT INTO t SELECT * FROM cte')).toBe('write');
    expect(classifySql('WITH a AS (SELECT 1), b AS (SELECT 2) UPDATE t SET x = 1')).toBe('write');
    expect(classifySql('WITH cte AS (SELECT 1) SELECT * FROM cte; DROP TABLE t')).toBe('write');
  });

  test('malformed WITH is conservative', () => {
    expect(classifySql('WITH')).toBe('write');
    expect(classifySql('WITH SELECT 1')).toBe('write');
    expect(classifySql('WITH a AS (SELECT 1')).toBe('write');
    expect(classifySql('WITH a AS SELECT 1')).toBe('write');
    expect(classifySql('WITH a AS (SELECT 1)')).toBe('write');
    expect(classifySql('WITH a AS ((SELECT 1) SELECT 2')).toBe('write');
  });
});

describe('classifySql malformed input', () => {
  test('never throws and treats unknown leading content as write', () => {
    for (const sql of [
      '@#$%',
      '123',
      "'literal'",
      'NOT A STATEMENT',
      'SELECT (',
      '/* /* nested */ SELECT 1',
      'WITH a AS (SELECT 1) , SELECT 1',
    ]) {
      expect(() => classifySql(sql), sql).not.toThrow();
    }
    expect(classifySql('@#$%')).toBe('write');
    expect(classifySql("'literal'")).toBe('write');
  });
});

describe('sqlSummary', () => {
  test('collapses whitespace and trims', () => {
    expect(sqlSummary('  SELECT\n\t1   FROM   t  ')).toBe('SELECT 1 FROM t');
    expect(sqlSummary('')).toBe('');
    expect(sqlSummary('   ')).toBe('');
  });

  test('truncates with ellipsis without exceeding max', () => {
    const sql = 'SELECT ' + 'a'.repeat(100);
    const defaultSummary = sqlSummary(sql);
    expect(defaultSummary.length).toBeLessThanOrEqual(80);
    expect(defaultSummary.endsWith('…')).toBe(true);

    const summary = sqlSummary(sql, 20);
    expect(summary.length).toBeLessThanOrEqual(20);
    expect(summary.endsWith('…')).toBe(true);
    expect(summary.startsWith('SELECT a')).toBe(true);

    expect(sqlSummary('SELECT 12345', 6)).toBe('SELEC…');
    expect(sqlSummary('abcdef', 1)).toBe('…');
    expect(sqlSummary('abcdef', 0)).toBe('');
  });

  test('returns text that fits unchanged', () => {
    expect(sqlSummary('SELECT 1', 80)).toBe('SELECT 1');
    expect(sqlSummary('SELECT 1', 8)).toBe('SELECT 1');
  });
});

describe('statementKeywords', () => {
  test('returns the leading keyword of each statement', () => {
    expect(statementKeywords('SELECT 1; drop table t; -- trailing')).toEqual(['SELECT', 'DROP']);
    expect(statementKeywords('/* c */ SHOW TABLES;;')).toEqual(['SHOW']);
    expect(statementKeywords('')).toEqual([]);
    expect(statementKeywords('-- only comment')).toEqual([]);
  });
});
