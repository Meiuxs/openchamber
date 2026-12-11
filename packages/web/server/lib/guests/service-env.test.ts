import { describe, expect, it } from 'vitest';

import { buildGuestServiceEnv } from '../fork/guest-service-fork.js';

const BUILTIN_CODEGRAPH = 'openchamber-builtin-codegraph';

const codeGraphEnv = ({ id }: { id: string }) => (
  id === BUILTIN_CODEGRAPH
    ? { OPENCHAMBER_CODEGRAPH_CLI: '/data/tools/codegraph/current/codegraph.js', OPENCHAMBER_NODE_BINARY: '/usr/bin/node' }
    : {}
);

const build = ({
  guestId = BUILTIN_CODEGRAPH,
  extraEnv = codeGraphEnv,
  inheritedEnv = { PATH: '/usr/bin', HOME: '/home/u' },
}: {
  guestId?: string;
  extraEnv?: (guest: { id: string }) => Record<string, string>;
  inheritedEnv?: Record<string, string>;
} = {}) => buildGuestServiceEnv({
  inheritedEnv,
  guestId,
  port: 4321,
  token: 'token-1',
  dataDir: '/guest-data',
  callbackUrl: 'http://127.0.0.1:9999/callback',
  extraEnv,
});

describe('buildGuestServiceEnv', () => {
  it('hands the CodeGraph CLI to the built-in CodeGraph service', () => {
    const env = build();

    expect(env.OPENCHAMBER_CODEGRAPH_CLI).toBe('/data/tools/codegraph/current/codegraph.js');
    expect(env.OPENCHAMBER_NODE_BINARY).toBe('/usr/bin/node');
  });

  it('does not leak CodeGraph variables to other guests', () => {
    const env = build({ guestId: 'someone-else' });

    expect(env.OPENCHAMBER_CODEGRAPH_CLI).toBeUndefined();
    expect(env.OPENCHAMBER_NODE_BINARY).toBeUndefined();
  });

  it('keeps the inherited environment and the service handshake', () => {
    const env = build();

    expect(env.PATH).toBe('/usr/bin');
    expect(env.HOME).toBe('/home/u');
    expect(env.OPENCHAMBER_UNRELATED).toBeUndefined();
    expect(env.OPENCHAMBER_SERVICE_PORT).toBe('4321');
    expect(env.OPENCHAMBER_SERVICE_TOKEN).toBe('token-1');
    expect(env.OPENCHAMBER_SERVICE_DATA_DIR).toBe('/guest-data');
    expect(env.OPENCHAMBER_HOST_CALLBACK_URL).toBe('http://127.0.0.1:9999/callback');
  });

  it('never lets extra env replace the service handshake', () => {
    const env = build({
      extraEnv: () => ({
        OPENCHAMBER_SERVICE_PORT: '1',
        OPENCHAMBER_SERVICE_TOKEN: 'stolen',
        OPENCHAMBER_SERVICE_DATA_DIR: '/elsewhere',
        OPENCHAMBER_HOST_CALLBACK_URL: 'http://evil.example/',
        OPENCHAMBER_SERVICE_SOCKETS: '{}',
      }),
    });

    expect(env.OPENCHAMBER_SERVICE_PORT).toBe('4321');
    expect(env.OPENCHAMBER_SERVICE_TOKEN).toBe('token-1');
    expect(env.OPENCHAMBER_SERVICE_DATA_DIR).toBe('/guest-data');
    expect(env.OPENCHAMBER_HOST_CALLBACK_URL).toBe('http://127.0.0.1:9999/callback');
    expect(env.OPENCHAMBER_SERVICE_SOCKETS).toBeUndefined();
  });
});
