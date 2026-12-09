import assert from 'node:assert/strict';
import test from 'node:test';

import { CorpctlError, EXIT_CODES } from '../src/errors.mjs';
import { errorEnvelope, okEnvelope } from '../src/envelope.mjs';

test('exposes the fixed exit code table', () => {
  assert.deepEqual(EXIT_CODES, {
    OK: 0,
    INTERNAL: 1,
    USAGE: 2,
    AUTH: 3,
    NOT_FOUND: 4,
    UPSTREAM: 5,
    CONFIRMATION: 6,
  });
  assert.ok(Object.isFrozen(EXIT_CODES));
});

test('CorpctlError keeps code, message, retryable, exitCode and details', () => {
  const details = { field: 'id' };
  const error = new CorpctlError('NOT_FOUND', 'Asset not found', {
    retryable: false,
    exitCode: EXIT_CODES.NOT_FOUND,
    details,
  });

  assert.ok(error instanceof Error);
  assert.equal(error.name, 'CorpctlError');
  assert.equal(error.code, 'NOT_FOUND');
  assert.equal(error.message, 'Asset not found');
  assert.equal(error.retryable, false);
  assert.equal(error.exitCode, 4);
  assert.equal(error.details, details);
});

test('CorpctlError defaults to INTERNAL and non-retryable', () => {
  const error = new CorpctlError('SOMETHING', 'Something broke');

  assert.equal(error.retryable, false);
  assert.equal(error.exitCode, EXIT_CODES.INTERNAL);
  assert.equal(error.details, null);
});

test('okEnvelope builds the success shape', () => {
  const envelope = okEnvelope({ id: 'a-1' }, { system: 'cmdb' });

  assert.deepEqual(envelope, {
    ok: true,
    data: { id: 'a-1' },
    meta: { system: 'cmdb' },
    error: null,
  });
});

test('okEnvelope defaults meta to an empty object', () => {
  assert.deepEqual(okEnvelope(null), { ok: true, data: null, meta: {}, error: null });
});

test('errorEnvelope maps CorpctlError fields without details', () => {
  const envelope = errorEnvelope(
    new CorpctlError('AUTH_FAILED', 'Upstream authentication failed', {
      retryable: false,
      exitCode: EXIT_CODES.AUTH,
      details: { token: 'should-not-leak' },
    }),
    { system: 'cmdb' },
  );

  assert.deepEqual(envelope, {
    ok: false,
    data: null,
    meta: { system: 'cmdb' },
    error: {
      code: 'AUTH_FAILED',
      message: 'Upstream authentication failed',
      retryable: false,
    },
  });
  assert.equal(JSON.stringify(envelope).includes('should-not-leak'), false);
});

test('errorEnvelope maps non-CorpctlError to INTERNAL without stack or details', () => {
  const source = new Error('secret upstream body');
  source.details = { token: 'details-secret' };
  source.stack = 'STACK_TRACE_SECRET';

  const envelope = errorEnvelope(source);

  assert.equal(envelope.ok, false);
  assert.equal(envelope.data, null);
  assert.deepEqual(envelope.meta, {});
  assert.deepEqual(envelope.error, {
    code: 'INTERNAL',
    message: 'Internal error',
    retryable: false,
  });
  assert.equal('stack' in envelope.error, false);
  assert.equal('details' in envelope.error, false);
  const serialized = JSON.stringify(envelope);
  assert.equal(serialized.includes('secret'), false);
  assert.equal(serialized.includes('STACK_TRACE_SECRET'), false);
});

test('errorEnvelope keeps retryable true only when the error says so', () => {
  const envelope = errorEnvelope(
    new CorpctlError('UPSTREAM_ERROR', 'Upstream unavailable', {
      retryable: true,
      exitCode: EXIT_CODES.UPSTREAM,
    }),
  );

  assert.equal(envelope.error.retryable, true);
  assert.equal(envelope.error.code, 'UPSTREAM_ERROR');
});
