import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createAuditLogger, defaultAuditPath, redact } from '../src/audit.mjs';

const SCHEMA_FIELDS = [
  'ts',
  'actor',
  'principal',
  'authMode',
  'session',
  'system',
  'resource',
  'action',
  'verb',
  'mode',
  'risk',
  'result',
  'summary',
  'durationMs',
  'dryRun',
  'idempotencyKey',
  'traceId',
  'redacted',
  'endpoint',
  'appVersion',
];

const FIXED_NOW = Date.parse('2026-12-09T10:00:00.000Z');

function createCapture() {
  const writes = [];
  return {
    writes,
    mkdir() {},
    appendFile(file, data, options) {
      writes.push({ file, data, options });
    },
  };
}

function createLogger(overrides = {}) {
  const capture = createCapture();
  const logger = createAuditLogger({
    file: 'audit.jsonl',
    env: {},
    now: () => FIXED_NOW,
    mkdir: capture.mkdir,
    appendFile: capture.appendFile,
    ...overrides,
  });
  return { capture, logger };
}

test('redact re-export masks recursively, URLs and keeps structure', () => {
  const input = {
    id: 'A-1',
    token: 'abc',
    nested: { authorization: 'Bearer x', name: 'asset' },
    list: [{ secret: 's', ok: 1 }],
    url: 'https://user:pw@host/x',
  };

  assert.deepEqual(redact(input), {
    id: 'A-1',
    token: '***',
    nested: { authorization: '***', name: 'asset' },
    list: [{ secret: '***', ok: 1 }],
    url: 'https://***@host/x',
  });
});

test('log redacts the event before writing a single JSON line', () => {
  const { capture, logger } = createLogger({ appVersion: '2.11.0', endpoint: 'https://cmdb.corp.internal/api' });

  const result = logger.log({
    system: 'cmdb',
    resource: 'asset',
    action: 'create',
    token: 'super-secret',
    summary: 'see https://user:pw@host/x',
  });

  assert.deepEqual(result, { ok: true, error: null });
  assert.equal(capture.writes.length, 1);
  const { data } = capture.writes[0];
  assert.ok(data.endsWith('\n'));
  assert.equal(data.trim().split('\n').length, 1);

  const event = JSON.parse(data);
  assert.equal(event.token, '***');
  assert.equal(event.summary, 'see https://***@host/x');
  assert.equal(event.redacted, true);
  assert.equal(event.endpoint, 'https://cmdb.corp.internal/api');
  assert.equal(event.appVersion, '2.11.0');
  assert.equal(event.dryRun, false);
});

test('log keeps the schema session field and reports clean events', () => {
  const { capture, logger } = createLogger({ env: { CORPCTL_SESSION: 'sess-123' } });

  assert.deepEqual(logger.log({ system: 'cmdb' }), { ok: true, error: null });
  const event = JSON.parse(capture.writes[0].data);

  assert.equal(event.session, 'sess-123');
  assert.equal(event.redacted, false);
  assert.equal(event.system, 'cmdb');
});

test('ensureWritable throws AUDIT_UNAVAILABLE when appending fails', () => {
  const logger = createAuditLogger({
    file: path.join(os.tmpdir(), 'corpctl-audit-unwritable', 'audit.jsonl'),
    env: {},
    now: () => FIXED_NOW,
    mkdir() {},
    appendFile() {
      const error = new Error('EACCES: permission denied');
      error.code = 'EACCES';
      throw error;
    },
  });

  assert.throws(
    () => logger.ensureWritable(),
    (error) => {
      assert.ok(error instanceof Error);
      assert.equal(error.name, 'CorpctlError');
      assert.equal(error.code, 'AUDIT_UNAVAILABLE');
      assert.equal(error.exitCode, 1);
      return true;
    },
  );
});

test('ensureWritable throws AUDIT_UNAVAILABLE when the directory cannot be created', () => {
  const logger = createAuditLogger({
    file: 'audit.jsonl',
    env: {},
    now: () => FIXED_NOW,
    mkdir() {
      const error = new Error('EACCES: permission denied');
      error.code = 'EACCES';
      throw error;
    },
    appendFile() {},
  });

  assert.throws(() => logger.ensureWritable(), (error) => error.code === 'AUDIT_UNAVAILABLE');
});

test('log returns ok false instead of throwing when the write fails', () => {
  const logger = createAuditLogger({
    file: 'audit.jsonl',
    env: {},
    now: () => FIXED_NOW,
    mkdir() {},
    appendFile() {
      throw new Error('disk full');
    },
  });

  const result = logger.log({ system: 'cmdb' });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'disk full');
});

test('timestamp is ISO and every schema field is present in a fixed order', () => {
  const { capture, logger } = createLogger();

  assert.equal(logger.log({ system: 'cmdb', action: 'read', result: 'ok' }).ok, true);
  const event = JSON.parse(capture.writes[0].data);

  assert.equal(event.ts, '2026-12-09T10:00:00.000Z');
  assert.deepEqual(Object.keys(event), SCHEMA_FIELDS);
  assert.equal(event.system, 'cmdb');
  assert.equal(event.action, 'read');
  assert.equal(event.result, 'ok');
  assert.equal(event.dryRun, false);
  assert.equal(event.redacted, false);
  assert.equal(event.durationMs, null);
  assert.equal(event.idempotencyKey, null);
  assert.equal(event.traceId, null);
});

test('defaultAuditPath is user-level on every platform', () => {
  assert.equal(
    defaultAuditPath({
      platform: 'win32',
      env: { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' },
      home: 'C:\\Users\\u',
    }),
    path.win32.join('C:\\Users\\u\\AppData\\Local', 'CorpCtl', 'audit.jsonl'),
  );
  assert.equal(
    defaultAuditPath({ platform: 'darwin', env: {}, home: '/Users/u' }),
    '/Users/u/Library/Application Support/CorpCtl/audit.jsonl',
  );
  assert.equal(
    defaultAuditPath({ platform: 'linux', env: {}, home: '/home/u' }),
    '/home/u/.local/share/corpctl/audit.jsonl',
  );
});

test('writes JSONL to a real temporary directory with restrictive modes', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'corpctl-audit-'));
  const dir = path.join(root, 'CorpCtl');
  const file = path.join(dir, 'audit.jsonl');

  try {
    const logger = createAuditLogger({ file, env: {}, now: () => FIXED_NOW });
    logger.ensureWritable();
    assert.equal(logger.log({ system: 'cmdb' }).ok, true);
    assert.equal(logger.log({ system: 'gitlab' }).ok, true);

    const lines = readFileSync(file, 'utf8').trim().split('\n');
    assert.equal(lines.length, 2);
    assert.equal(JSON.parse(lines[0]).system, 'cmdb');
    assert.equal(JSON.parse(lines[1]).system, 'gitlab');

    if (process.platform !== 'win32') {
      assert.equal(statSync(dir).mode & 0o777, 0o700);
      assert.equal(statSync(file).mode & 0o777, 0o600);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
