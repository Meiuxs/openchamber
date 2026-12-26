import net from 'node:net';

const MAX_PROBE_TURNS = 4_000_000;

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

/**
 * Waits until a listener that just closed stops accepting connections. A
 * loopback port can stay briefly reachable after `close` resolves, so a port
 * handed to another process before this point can make its `listen` fail with
 * EADDRINUSE.
 */
export async function waitForPortClosed(port, maxTurns = MAX_PROBE_TURNS) {
  for (let turn = 0; turn < maxTurns; turn += 1) {
    if (!await connects(port)) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error(`Port ${port} remained reachable`);
}

/** Reserves a loopback port and returns it only after its probe listener is closed. */
export async function reserveLoopbackPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    await new Promise((resolve) => server.close(resolve));
    throw new Error('Could not reserve a loopback port');
  }
  const port = address.port;
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  await waitForPortClosed(port);
  return port;
}

/**
 * Retries an operation that lost an unreserved loopback port to another
 * listener. A port returned by `reserveLoopbackPort` is free only until
 * another process binds it, so parallel suites can hit a transient EADDRINUSE.
 */
export async function retryOnPortConflict(operation, maxAttempts = 5, retryDelayMs = 20) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
      if (attempt >= maxAttempts || (code !== 'EADDRINUSE' && !message.includes('EADDRINUSE'))) throw error;
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    }
  }
}
