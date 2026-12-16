import { expect, test } from 'vitest';

import { classifyDbhubFailure } from './dbhub-probe.js';

const TIMEOUT = 'Connection test timed out';

test('a refused connection is a database failure, not a startup failure', () => {
  expect(classifyDbhubFailure([
    'Connecting to 1 database source(s)...',
    'Failed to connect to MySQL database: Error: connect ECONNREFUSED 10.0.0.9:3306',
  ].join('\n'), TIMEOUT)).toBe('connection');
});

test('an authentication or unknown database error is a database failure', () => {
  expect(classifyDbhubFailure("Access denied for user 'app'@'10.1.1.1'", TIMEOUT)).toBe('connection');
  expect(classifyDbhubFailure('FATAL: database "orders" does not exist', TIMEOUT)).toBe('connection');
});

test('a probe that never answered is a timeout', () => {
  expect(classifyDbhubFailure(TIMEOUT, TIMEOUT)).toBe('timeout');
});

test('npx that cannot start or fetch the package is a startup failure', () => {
  expect(classifyDbhubFailure('Could not start npx: spawn npx ENOENT', TIMEOUT)).toBe('startup');
  expect(classifyDbhubFailure('npm error 404 Not Found - GET https://registry.npmjs.org/@bytebase%2fdbhub', TIMEOUT)).toBe('startup');
  expect(classifyDbhubFailure('npm error code ECONNREFUSED\nnpm error errno ECONNREFUSED', TIMEOUT)).toBe('startup');
});

test('an unexplained exit is a startup failure rather than a guess', () => {
  expect(classifyDbhubFailure('dbhub exited before answering', TIMEOUT)).toBe('startup');
});
