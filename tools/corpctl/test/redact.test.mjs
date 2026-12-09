import test from 'node:test';
import assert from 'node:assert/strict';

import { redact, isSensitiveKey } from '../src/redact.mjs';

test('masks sensitive keys recursively and keeps shape', () => {
  const input = {
    id: 'A-1',
    token: 'abc',
    nested: { authorization: 'Bearer x', name: 'asset' },
    list: [{ secret: 's', ok: 1 }],
  };
  assert.deepEqual(redact(input), {
    id: 'A-1',
    token: '***',
    nested: { authorization: '***', name: 'asset' },
    list: [{ secret: '***', ok: 1 }],
  });
});

test('strips URL userinfo and bearer values', () => {
  assert.equal(redact('see https://user:pw@host/x'), 'see https://***@host/x');
  assert.equal(redact('Authorization: Bearer abc.def-1'), 'Authorization: Bearer ***');
});

test('masks expanded sensitive key names', () => {
  assert.deepEqual(
    redact({
      pwd: 'S3cr3t',
      passwd: 'p',
      passphrase: 'pp',
      access_key: 'x',
      private_key: 'k',
      client_secret: 'cs',
      api_key: 'ak',
      apiKey: 'ak2',
      accessToken: 'at',
    }),
    {
      pwd: '***',
      passwd: '***',
      passphrase: '***',
      access_key: '***',
      private_key: '***',
      client_secret: '***',
      api_key: '***',
      apiKey: '***',
      accessToken: '***',
    },
  );
});

test('masks secret HTTP header values in strings', () => {
  assert.equal(redact('PRIVATE-TOKEN: abc'), 'PRIVATE-TOKEN: ***');
  assert.equal(redact('X-Api-Key: abc123'), 'X-Api-Key: ***');
  assert.equal(redact('Cookie: sid=abc'), 'Cookie: ***');
  assert.equal(redact('x-api-key: abc123'), 'x-api-key: ***');
});

test('masks sensitive URL query parameters', () => {
  assert.equal(redact('https://h/api?token=secret'), 'https://h/api?token=***');
  assert.equal(
    redact('https://h/api?token=secret&access_token=abc'),
    'https://h/api?token=***&access_token=***',
  );
  assert.equal(
    redact('https://h/api?client_secret=topsecretvalue&id=1'),
    'https://h/api?client_secret=***&id=1',
  );
});

test('handles circular structures without throwing', () => {
  const node = { id: 1 };
  node.self = node;
  assert.equal(redact(node).self, '[circular]');
});

test('flags sensitive key names', () => {
  assert.equal(isSensitiveKey('PRIVATE-TOKEN'), true);
  assert.equal(isSensitiveKey('id'), false);
});

test('matches credential keys by segment boundary and camelCase, not by substring', () => {
  for (const key of [
    'access_token',
    'PRIVATE-TOKEN',
    'client_secret',
    'apiKey',
    'accessToken',
    'private_key',
    'api_key',
    'aws_access_key_id',
    'secret_key',
  ]) {
    assert.equal(isSensitiveKey(key), true, key);
  }

  assert.deepEqual(
    redact({
      access_token: 'a',
      PRIVATE_TOKEN: 'b',
      client_secret: 'c',
      apiKey: 'd',
      accessToken: 'e',
    }),
    {
      access_token: '***',
      PRIVATE_TOKEN: '***',
      client_secret: '***',
      apiKey: '***',
      accessToken: '***',
    },
  );
});

test('keeps ordinary keys that merely contain a credential word', () => {
  const input = {
    sessionId: 'sess-1',
    obsession: 'hobby',
    authorization_status: 'granted',
    status: 'ok',
  };

  assert.deepEqual(redact(input), input);
  for (const key of ['sessionId', 'obsession', 'authorization_status', 'status']) {
    assert.equal(isSensitiveKey(key), false, key);
  }
});

test('query redaction ignores non-sensitive lookalike parameter names', () => {
  assert.equal(
    redact('https://h/api?sessionId=s1&authorization_status=ok&token=secret'),
    'https://h/api?sessionId=s1&authorization_status=ok&token=***',
  );
  assert.equal(
    redact('https://h/api?apiKey=k&client_secret=s'),
    'https://h/api?apiKey=***&client_secret=***',
  );
});
