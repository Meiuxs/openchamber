import assert from 'node:assert/strict';
import net from 'node:net';
import test from 'node:test';

import { reserveLoopbackPort, retryOnPortConflict, waitForPortClosed } from './loopback-port.mjs';

const connects = (port) => new Promise((resolve) => {
  const socket = net.createConnection({ host: '127.0.0.1', port });
  socket.once('connect', () => {
    socket.destroy();
    resolve(true);
  });
  socket.once('error', () => {
    socket.destroy();
    resolve(false);
  });
});

test('reserveLoopbackPort returns a port that refuses connections', async () => {
  const port = await reserveLoopbackPort();

  assert.equal(await connects(port), false);
});

test('waitForPortClosed waits until the listener closes', async () => {
  const server = net.createServer((socket) => socket.destroy());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  let settled = false;
  const closed = waitForPortClosed(port).then(() => {
    settled = true;
  });
  for (let turn = 0; turn < 5; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(settled, false);

  await new Promise((resolve) => server.close(resolve));
  await closed;

  assert.equal(settled, true);
});

test('waitForPortClosed reports a listener that stays reachable', async () => {
  const server = net.createServer((socket) => socket.destroy());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await assert.rejects(waitForPortClosed(port, 1), new RegExp(`Port ${port} remained reachable`));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('retryOnPortConflict repeats a start that lost its port to another listener', async () => {
  let attempts = 0;
  const result = await retryOnPortConflict(async () => {
    attempts += 1;
    if (attempts < 3) throw new Error('Error: listen EADDRINUSE: address already in use 127.0.0.1:4000');
    return 'started';
  }, 5, 0);

  assert.equal(result, 'started');
  assert.equal(attempts, 3);
});

test('retryOnPortConflict preserves unrelated failures and the attempt limit', async () => {
  let unrelatedAttempts = 0;
  await assert.rejects(retryOnPortConflict(async () => {
    unrelatedAttempts += 1;
    throw new Error('service crashed');
  }, 5, 0), /service crashed/);
  assert.equal(unrelatedAttempts, 1);

  let conflictAttempts = 0;
  await assert.rejects(retryOnPortConflict(async () => {
    conflictAttempts += 1;
    throw Object.assign(new Error('bind failed'), { code: 'EADDRINUSE' });
  }, 2, 0), /bind failed/);
  assert.equal(conflictAttempts, 2);
});
