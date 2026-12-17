import assert from 'node:assert/strict';
import test from 'node:test';

import { parseArgv } from '../src/args.mjs';

function isUsage(error) {
  return error && error.code === 'USAGE' && error.exitCode === 2;
}

test('parses a resource command and query options', () => {
  const parsed = parseArgv([
    'gitlab',
    'mr',
    'list',
    '--project',
    'group/repo',
    '--state',
    'opened',
    '--limit',
    '50',
  ]);

  assert.equal(parsed.kind, 'resource');
  assert.equal(parsed.system, 'gitlab');
  assert.equal(parsed.resource, 'mr');
  assert.equal(parsed.verb, 'list');
  assert.equal(parsed.params.project, 'group/repo');
  assert.equal(parsed.params.state, 'opened');
  assert.equal(parsed.options.limit, 50);
});

test('resource commands expose the documented option defaults', () => {
  const { options } = parseArgv(['cmdb', 'asset', 'get', '--id', 'a-1']);

  assert.deepEqual(options, {
    limit: 20,
    cursor: null,
    fields: [],
    timeoutMs: 30000,
    data: null,
    dataFile: null,
    idempotencyKey: null,
    dryRun: false,
    confirm: false,
    json: false,
    force: false,
    template: 'default',
    open: false,
  });
});

test('supports global health, system health, and describe', () => {
  assert.equal(parseArgv(['health']).kind, 'global-health');
  assert.equal(parseArgv(['cmdb', 'health']).kind, 'system');
  assert.equal(parseArgv(['cmdb', 'health']).verb, 'health');
  assert.equal(parseArgv(['cmdb', 'describe']).verb, 'describe');
  assert.equal(parseArgv(['cmdb', 'describe']).system, 'cmdb');
});

test('parses auth commands and init', () => {
  const set = parseArgv(['auth', 'set', 'cmdb']);
  assert.equal(set.kind, 'auth');
  assert.equal(set.action, 'set');
  assert.equal(set.system, 'cmdb');
  assert.equal(parseArgv(['auth', 'status', 'cmdb']).action, 'status');
  assert.equal(parseArgv(['auth', 'delete', 'cmdb']).action, 'delete');
  assert.equal(parseArgv(['auth', 'probe', 'cmdb']).action, 'probe');
  assert.equal(parseArgv(['init']).kind, 'init');
  assert.equal(parseArgv(['init', '--force']).options.force, true);
  assert.equal(parseArgv(['init']).options.template, 'default');
  assert.equal(parseArgv(['init', '--template', 'sso']).options.template, 'sso');
});

test('parses auth login with its system id and valid global flags', () => {
  const parsed = parseArgv(['auth', 'login', 'cmdb']);
  assert.equal(parsed.kind, 'auth');
  assert.equal(parsed.action, 'login');
  assert.equal(parsed.system, 'cmdb');

  assert.throws(() => parseArgv(['auth', 'login', 'cmdb', 'extra']), isUsage);
  assert.equal(parseArgv(['auth', 'login', 'cmdb', '--open']).options.open, true);
  assert.equal(parseArgv(['auth', 'login', 'cmdb', '--json']).options.json, true);
  assert.equal(parseArgv(['auth', 'login', 'cmdb', '--timeout=5']).options.timeoutMs, 5000);
  assert.throws(() => parseArgv(['auth', 'login', 'cmdb', '--limit', '5']), isUsage);
  assert.throws(() => parseArgv(['auth', 'login', 'cmdb', '--dry-run']), isUsage);
});

test('auth set, status, delete, login, and probe all require a system', () => {
  for (const action of ['set', 'status', 'delete', 'login', 'probe']) {
    assert.throws(() => parseArgv(['auth', action]), isUsage, `expected USAGE for auth ${action}`);
  }
  assert.throws(() => parseArgv(['auth', 'reset', 'cmdb']), isUsage);
});

test('--open and --template stay query parameters on resource commands', () => {
  const parsed = parseArgv(['cmdb', 'asset', 'list', '--open', 'true', '--template', 'x']);

  assert.equal(parsed.kind, 'resource');
  assert.equal(parsed.params.open, 'true');
  assert.equal(parsed.params.template, 'x');
  assert.equal(parsed.options.open, false);
  assert.equal(parsed.options.template, 'default');
});

test('--template and --open are limited to the commands that use them', () => {
  assert.throws(() => parseArgv(['init', '--template', 'other']), isUsage);
  assert.throws(() => parseArgv(['health', '--template', 'sso']), isUsage);
  assert.throws(() => parseArgv(['cmdb', 'health', '--open']), isUsage);
  assert.throws(() => parseArgv(['auth', 'probe', 'cmdb', '--open']), isUsage);
});

test('parses help and version', () => {
  assert.equal(parseArgv(['--help']).kind, 'help');
  assert.equal(parseArgv(['--version']).kind, 'version');
  assert.equal(parseArgv(['gitlab', 'mr', 'list', '--help']).kind, 'help');
});

test('splits and deduplicates --fields, converts --timeout seconds to milliseconds', () => {
  const { options } = parseArgv([
    'cmdb',
    'asset',
    'list',
    '--fields',
    'id, name,id , owner',
    '--timeout',
    '1.5',
    '--cursor',
    'abc',
    '--json',
  ]);

  assert.deepEqual(options.fields, ['id', 'name', 'owner']);
  assert.equal(options.timeoutMs, 1500);
  assert.equal(options.cursor, 'abc');
  assert.equal(options.json, true);
});

test('accepts limit boundaries and rejects out-of-range or non-integer limits', () => {
  assert.equal(parseArgv(['a', 'b', 'list', '--limit', '1']).options.limit, 1);
  assert.equal(parseArgv(['a', 'b', 'list', '--limit', '200']).options.limit, 200);
  for (const value of ['0', '201', '-1', '1.5', 'abc']) {
    assert.throws(() => parseArgv(['a', 'b', 'list', '--limit', value]), /limit/i);
  }
});

test('rejects invalid timeouts', () => {
  for (const value of ['0', '-1', 'abc']) {
    assert.throws(() => parseArgv(['a', 'b', 'list', '--timeout', value]), /timeout/i);
  }
});

test('unknown --name value goes to params, unknown bare --name is a usage error', () => {
  const parsed = parseArgv(['cmdb', 'asset', 'list', '--filter', 'owner=me']);
  assert.equal(parsed.params.filter, 'owner=me');

  assert.throws(() => parseArgv(['cmdb', 'asset', 'list', '--bogus']), (error) => {
    assert.ok(isUsage(error));
    assert.match(error.message, /bogus/);
    return true;
  });
});

test('accepts --name=value for options and query params', () => {
  const parsed = parseArgv([
    'cmdb',
    'asset',
    'list',
    '--limit=50',
    '--fields=id,name',
    '--timeout=1.5',
    '--filter=owner=me',
  ]);

  assert.equal(parsed.options.limit, 50);
  assert.deepEqual(parsed.options.fields, ['id', 'name']);
  assert.equal(parsed.options.timeoutMs, 1500);
  assert.equal(parsed.params.filter, 'owner=me');

  const created = parseArgv(['cmdb', 'asset', 'create', '--data={"name":"x"}', '--confirm']);
  assert.deepEqual(created.options.data, { name: 'x' });
  assert.equal(created.options.confirm, true);

  assert.throws(() => parseArgv(['cmdb', 'asset', 'list', '--dry-run=true']), isUsage);
  assert.throws(() => parseArgv(['init', '--force=1']), isUsage);
  assert.equal(parseArgv(['cmdb', 'asset', 'list', '--open=true']).params.open, 'true');
});

test('rejects options that are not valid for the command scope', () => {
  for (const argv of [
    ['health', '--force'],
    ['cmdb', 'describe', '--force'],
    ['cmdb', 'asset', 'list', '--confirm'],
    ['cmdb', 'asset', 'list', '--dry-run'],
    ['cmdb', 'asset', 'list', '--idempotency-key', 'k'],
    ['auth', 'set', 'cmdb', '--dry-run'],
    ['init', '--confirm'],
    ['cmdb', 'asset', 'create', '--data', '{}', '--fields', 'id'],
    ['cmdb', 'asset', 'get', '--id', 'a1', '--limit', '5'],
    ['cmdb', 'asset', 'get', '--id', 'a1', '--cursor', 'c1'],
    ['auth', 'status', 'cmdb', '--fields', 'id'],
  ]) {
    assert.throws(() => parseArgv(argv), isUsage, `expected USAGE for ${JSON.stringify(argv)}`);
  }
});

test('extra positional arguments are not echoed into the usage error', () => {
  assert.throws(
    () => parseArgv(['cmdb', 'item', 'get', 'a1', 'SUPER-SECRET']),
    (error) => isUsage(error) && !error.message.includes('SUPER-SECRET'),
  );
});

test('rejects unknown commands and verbs', () => {
  for (const argv of [
    [],
    ['frobnicate'],
    ['cmdb', 'asset'],
    ['cmdb', 'asset', 'frobnicate'],
    ['auth'],
    ['auth', 'set'],
    ['auth', 'reset', 'cmdb'],
    ['cmdb', 'asset', 'list', 'extra'],
    ['cmdb', 'unknown-system-subcommand'],
  ]) {
    assert.throws(() => parseArgv(argv), isUsage, `expected USAGE for ${JSON.stringify(argv)}`);
  }
});

test('rejects unknown options on non-resource commands', () => {
  assert.throws(() => parseArgv(['health', '--bogus', 'value']), isUsage);
  assert.throws(() => parseArgv(['init', '--bogus']), isUsage);
});

test('--data is accepted for write commands and parsed as JSON', () => {
  const create = parseArgv(['gitlab', 'mr', 'create', '--data', '{"title":"x"}']);
  assert.deepEqual(create.options.data, { title: 'x' });

  const update = parseArgv(['gitlab', 'mr', 'update', '--data', '{"title":"y"}']);
  assert.deepEqual(update.options.data, { title: 'y' });
});

test('--data is rejected for read and non-resource commands', () => {
  for (const argv of [
    ['gitlab', 'mr', 'list', '--data', '{}'],
    ['gitlab', 'mr', 'get', '--data', '{}'],
    ['gitlab', 'mr', 'search', '--data', '{}'],
    ['cmdb', 'health', '--data', '{}'],
  ]) {
    assert.throws(() => parseArgv(argv), /data/i, `expected data error for ${JSON.stringify(argv)}`);
  }
});

test('--data and --data-file are mutually exclusive', () => {
  assert.throws(
    () => parseArgv(['gitlab', 'mr', 'create', '--data', '{}', '--data-file', 'body.json']),
    /data/i,
  );
  assert.throws(
    () => parseArgv(['gitlab', 'mr', 'list', '--data-file', 'body.json']),
    /data/i,
  );
});

test('--dry-run and --confirm are mutually exclusive', () => {
  assert.throws(
    () => parseArgv(['gitlab', 'mr', 'create', '--dry-run', '--confirm']),
    /dry-run/i,
  );
  assert.throws(() => parseArgv(['gitlab', 'mr', 'list', '--dry-run', '--confirm']), /dry-run/i);
});

test('--data-file and --idempotency-key are parsed for write commands', () => {
  const { options } = parseArgv([
    'gitlab',
    'mr',
    'create',
    '--data-file',
    'body.json',
    '--idempotency-key',
    'key-1',
    '--dry-run',
  ]);
  assert.equal(options.dataFile, 'body.json');
  assert.equal(options.idempotencyKey, 'key-1');
  assert.equal(options.dryRun, true);
});

test('recognises every documented resource verb', () => {
  for (const verb of ['list', 'get', 'search', 'create', 'update', 'delete']) {
    const parsed = parseArgv(['cmdb', 'asset', verb]);
    assert.equal(parsed.kind, 'resource');
    assert.equal(parsed.system, 'cmdb');
    assert.equal(parsed.resource, 'asset');
    assert.equal(parsed.verb, verb);
  }
});

test('every usage error carries exit code 2', () => {
  const invalid = [
    ['a', 'b', 'list', '--limit', '999'],
    ['a', 'b', 'list', '--unknown-flag'],
    ['a', 'b', 'create', '--dry-run', '--confirm'],
    ['a', 'b', 'list', '--data', '{}'],
    ['nope'],
  ];

  for (const argv of invalid) {
    assert.throws(() => parseArgv(argv), (error) => {
      assert.ok(error instanceof Error);
      assert.equal(error.code, 'USAGE');
      assert.equal(error.exitCode, 2);
      return true;
    });
  }
});
