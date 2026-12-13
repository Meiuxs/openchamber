import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';

import {
  createOidcProvider,
  isExpired,
  parseStoredCredential,
  runLoginCommand,
  serializeStoredCredential,
} from '../src/auth-providers.mjs';

/**
 * Start a loopback HTTP server and record every request, including its raw
 * body, so tests can assert the wire format without touching the network.
 */
function startServer(handler) {
  return new Promise((resolve, reject) => {
    const requests = [];
    const server = createServer((req, res) => {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('error', () => {});
      res.on('error', () => {});
      req.on('end', () => {
        const request = {
          method: req.method,
          url: req.url,
          headers: req.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        };
        requests.push(request);
        try {
          handler(request, res);
        } catch {
          res.statusCode = 500;
          res.end('handler error');
        }
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        requests,
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        close: () =>
          new Promise((done) => {
            server.closeAllConnections?.();
            server.close(() => done());
          }),
      });
    });
  });
}

function formBody(request) {
  return Object.fromEntries(new URLSearchParams(request.body));
}

function assertCorpctlError(error, code, exitCode) {
  assert.equal(error.name, 'CorpctlError');
  assert.equal(error.code, code);
  assert.equal(error.exitCode, exitCode);
  return true;
}

test('runLoginCommand trims stdout, forwards args, and disables the shell', () => {
  const calls = [];
  const credential = runLoginCommand(
    { command: 'get-token', args: ['--system', 'cmdb', 7] },
    {
      run: (command, args, options) => {
        calls.push({ command, args, options });
        return '  secret-value\n';
      },
    },
  );

  assert.equal(credential, 'secret-value');
  assert.deepEqual(calls[0].args, ['--system', 'cmdb', '7']);
  assert.equal(calls[0].command, 'get-token');
  assert.equal(calls[0].options.shell, false);
  assert.equal(calls[0].options.timeout, 120000);

  // A spawn-style result object is accepted as well.
  assert.equal(
    runLoginCommand({ command: 'get-token' }, { run: () => ({ status: 0, stdout: ' other\n' }) }),
    'other',
  );
  assert.throws(
    () => runLoginCommand({ command: 'get-token' }, { run: () => ({ status: 2, stdout: 'ignored' }) }),
    (error) => assertCorpctlError(error, 'AUTH_FAILED', 3),
  );
});

test('runLoginCommand maps a non-zero exit to AUTH_FAILED without echoing stderr', () => {
  assert.throws(
    () =>
      runLoginCommand(
        { command: 'get-token' },
        {
          run: () => {
            const error = new Error('token=super-secret');
            error.status = 1;
            error.stderr = 'super-secret';
            throw error;
          },
        },
      ),
    (error) =>
      assertCorpctlError(error, 'AUTH_FAILED', 3) && !error.message.includes('super-secret'),
  );
});

test('runLoginCommand maps empty output to AUTH_MISSING', () => {
  assert.throws(
    () => runLoginCommand({ command: 'get-token' }, { run: () => '  \n\t' }),
    (error) => assertCorpctlError(error, 'AUTH_MISSING', 3),
  );
  assert.throws(
    () => runLoginCommand({ command: 'get-token' }, { run: () => undefined }),
    (error) => assertCorpctlError(error, 'AUTH_MISSING', 3),
  );
});

test('discover, begin and poll follow RFC 8628, including slow_down', async () => {
  let tokenCalls = 0;
  const srv = await startServer((req, res) => {
    const origin = `http://${req.headers.host}`;
    res.setHeader('content-type', 'application/json');

    if (req.method === 'GET' && req.url === '/.well-known/openid-configuration') {
      res.end(
        JSON.stringify({
          device_authorization_endpoint: `${origin}/device`,
          token_endpoint: `${origin}/token`,
        }),
      );
      return;
    }
    if (req.method === 'POST' && req.url === '/device') {
      res.end(
        JSON.stringify({
          device_code: 'DEVICE-CODE',
          user_code: 'ABCD-EFGH',
          verification_uri: `${origin}/verify`,
          verification_uri_complete: `${origin}/verify?code=ABCD-EFGH`,
          expires_in: 600,
          interval: 5,
        }),
      );
      return;
    }
    if (req.method === 'POST' && req.url === '/token') {
      tokenCalls += 1;
      if (tokenCalls === 1) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: 'authorization_pending' }));
        return;
      }
      if (tokenCalls === 2) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: 'slow_down' }));
        return;
      }
      res.end(
        JSON.stringify({
          access_token: 'ACCESS-TOKEN',
          refresh_token: 'REFRESH-TOKEN',
          expires_in: 3600,
          token_type: 'Bearer',
        }),
      );
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });

  try {
    const provider = createOidcProvider(
      {
        issuer: srv.baseUrl,
        clientId: 'client-1',
        scopes: ['openid', 'profile'],
        audience: 'api://corp',
      },
      { now: () => 1000 },
    );

    const endpoints = await provider.discover();
    assert.deepEqual(endpoints, {
      deviceAuthorizationEndpoint: `${srv.baseUrl}/device`,
      tokenEndpoint: `${srv.baseUrl}/token`,
    });

    const device = await provider.begin();
    assert.deepEqual(device, {
      deviceCode: 'DEVICE-CODE',
      userCode: 'ABCD-EFGH',
      verificationUri: `${srv.baseUrl}/verify`,
      verificationUriComplete: `${srv.baseUrl}/verify?code=ABCD-EFGH`,
      intervalMs: 5000,
      expiresAt: 601000,
    });

    const deviceRequest = srv.requests.find((request) => request.url === '/device');
    assert.match(deviceRequest.headers['content-type'], /application\/x-www-form-urlencoded/);
    assert.deepEqual(formBody(deviceRequest), {
      client_id: 'client-1',
      scope: 'openid profile',
      audience: 'api://corp',
    });

    assert.equal(await provider.poll(device), null);
    assert.equal(device.intervalMs, 5000);
    assert.equal(await provider.poll(device), null);
    assert.equal(device.intervalMs, 10000);

    const token = await provider.poll(device);
    assert.deepEqual(token, {
      accessToken: 'ACCESS-TOKEN',
      refreshToken: 'REFRESH-TOKEN',
      expiresAt: 1000 + 3600 * 1000,
      tokenType: 'Bearer',
    });

    const tokenRequests = srv.requests.filter((request) => request.url === '/token');
    assert.equal(tokenRequests.length, 3);
    for (const request of tokenRequests) {
      assert.match(request.headers['content-type'], /application\/x-www-form-urlencoded/);
      const body = formBody(request);
      assert.equal(body.grant_type, 'urn:ietf:params:oauth:grant-type:device_code');
      assert.equal(body.device_code, 'DEVICE-CODE');
      assert.equal(body.client_id, 'client-1');
    }
  } finally {
    await srv.close();
  }
});

test('poll maps access_denied and expired_token to AUTH_FAILED', async () => {
  for (const upstreamError of ['access_denied', 'expired_token']) {
    const srv = await startServer((req, res) => {
      res.statusCode = 400;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ error: upstreamError }));
    });
    try {
      const provider = createOidcProvider(
        {
          clientId: 'client-1',
          deviceAuthorizationEndpoint: `${srv.baseUrl}/device`,
          tokenEndpoint: `${srv.baseUrl}/token`,
        },
        { now: () => 0 },
      );
      await assert.rejects(
        provider.poll({ deviceCode: 'DEVICE-CODE', intervalMs: 5000 }),
        (error) => assertCorpctlError(error, 'AUTH_FAILED', 3),
      );
    } finally {
      await srv.close();
    }
  }
});

test('poll maps a 5xx to UPSTREAM_ERROR without leaking the response body', async () => {
  const srv = await startServer((req, res) => {
    res.statusCode = 503;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ error: 'unavailable', detail: 'LEAK-MARKER-DEVICE-CODE' }));
  });
  try {
    const provider = createOidcProvider(
      {
        clientId: 'client-1',
        deviceAuthorizationEndpoint: `${srv.baseUrl}/device`,
        tokenEndpoint: `${srv.baseUrl}/token`,
      },
      { now: () => 0 },
    );
    await assert.rejects(
      provider.poll({ deviceCode: 'DEVICE-CODE', intervalMs: 5000 }),
      (error) =>
        assertCorpctlError(error, 'UPSTREAM_ERROR', 5) &&
        !error.message.includes('LEAK-MARKER-DEVICE-CODE'),
    );
  } finally {
    await srv.close();
  }
});

test('refresh keeps the old refresh token and maps invalid_grant to AUTH_FAILED', async () => {
  let calls = 0;
  const srv = await startServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    calls += 1;
    if (calls === 1) {
      res.end(
        JSON.stringify({
          access_token: 'NEW-ACCESS',
          expires_in: 120,
          token_type: 'bearer',
        }),
      );
      return;
    }
    res.statusCode = 400;
    res.end(JSON.stringify({ error: 'invalid_grant', detail: 'LEAK-MARKER-REFRESH' }));
  });
  try {
    const provider = createOidcProvider(
      {
        clientId: 'client-1',
        deviceAuthorizationEndpoint: `${srv.baseUrl}/device`,
        tokenEndpoint: `${srv.baseUrl}/token`,
      },
      { now: () => 5000 },
    );

    const refreshed = await provider.refresh('OLD-REFRESH');
    assert.deepEqual(refreshed, {
      accessToken: 'NEW-ACCESS',
      refreshToken: 'OLD-REFRESH',
      expiresAt: 5000 + 120 * 1000,
      tokenType: 'bearer',
    });

    const request = srv.requests[0];
    assert.match(request.headers['content-type'], /application\/x-www-form-urlencoded/);
    assert.deepEqual(formBody(request), {
      grant_type: 'refresh_token',
      refresh_token: 'OLD-REFRESH',
      client_id: 'client-1',
    });

    await assert.rejects(
      provider.refresh('OLD-REFRESH'),
      (error) =>
        assertCorpctlError(error, 'AUTH_FAILED', 3) && !error.message.includes('LEAK-MARKER-REFRESH'),
    );
  } finally {
    await srv.close();
  }
});

test('missing issuer and explicit endpoints is AUTH_CONFIG_INVALID', () => {
  assert.throws(
    () => createOidcProvider({ clientId: 'client-1' }),
    (error) => assertCorpctlError(error, 'AUTH_CONFIG_INVALID', 2),
  );
  assert.throws(
    () =>
      createOidcProvider({
        clientId: 'client-1',
        tokenEndpoint: 'https://id.example/token',
      }),
    (error) => assertCorpctlError(error, 'AUTH_CONFIG_INVALID', 2),
  );
  assert.throws(
    () =>
      createOidcProvider({
        clientId: 'client-1',
        deviceAuthorizationEndpoint: 'https://id.example/device',
      }),
    (error) => assertCorpctlError(error, 'AUTH_CONFIG_INVALID', 2),
  );

  // Discovery-capable and fully-explicit configurations are accepted.
  assert.doesNotThrow(() => createOidcProvider({ clientId: 'client-1', issuer: 'https://id.example' }));
  assert.doesNotThrow(() =>
    createOidcProvider({
      clientId: 'client-1',
      deviceAuthorizationEndpoint: 'https://id.example/device',
      tokenEndpoint: 'https://id.example/token',
    }),
  );
});

test('stored credential codecs round-trip and reject unusable values', () => {
  const stored = {
    accessToken: 'ACCESS',
    refreshToken: 'REFRESH',
    expiresAt: 123456,
    tokenType: 'Bearer',
  };
  assert.deepEqual(parseStoredCredential(serializeStoredCredential(stored)), {
    kind: 'oidc',
    ...stored,
  });

  // A bare value belongs to a non-OIDC scheme and is preserved verbatim.
  assert.equal(serializeStoredCredential('PRIVATE-TOKEN-VALUE'), 'PRIVATE-TOKEN-VALUE');
  assert.equal(parseStoredCredential('PRIVATE-TOKEN-VALUE'), null);

  assert.equal(parseStoredCredential('not json'), null);
  assert.equal(parseStoredCredential('{"refreshToken":"only"}'), null);
  assert.equal(parseStoredCredential(''), null);
  assert.equal(parseStoredCredential(null), null);

  // snake_case values written by other tools still load.
  assert.deepEqual(
    parseStoredCredential(
      JSON.stringify({ access_token: 'A', refresh_token: 'R', expires_at: 9, token_type: 'MAC' }),
    ),
    { kind: 'oidc', accessToken: 'A', refreshToken: 'R', expiresAt: 9, tokenType: 'MAC' },
  );

  // A value explicitly marked as another credential kind is never treated as
  // OIDC, so a system switched between `login` and `oidc` cannot misread it.
  assert.equal(parseStoredCredential(JSON.stringify({ kind: 'login', accessToken: 'A' })), null);
});

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

const EXPLICIT_ENDPOINTS = {
  clientId: 'client-1',
  deviceAuthorizationEndpoint: 'https://idp.example/device',
  tokenEndpoint: 'https://idp.example/token',
};

test('OIDC requests never follow redirects', async () => {
  const calls = [];
  const provider = createOidcProvider(EXPLICIT_ENDPOINTS, {
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      // A 307/308 would replay the form body (device code, refresh token).
      return jsonResponse({}, 307);
    },
  });

  await assert.rejects(provider.begin(), (error) =>
    assertCorpctlError(error, 'UPSTREAM_ERROR', 5),
  );
  assert.equal(calls[0].init.redirect, 'manual');
});

test('a 2xx response that is not a JSON object is an UPSTREAM_ERROR', async () => {
  const provider = createOidcProvider(EXPLICIT_ENDPOINTS, {
    fetchImpl: async () => jsonResponse('null'),
  });
  await assert.rejects(provider.begin(), (error) =>
    assertCorpctlError(error, 'UPSTREAM_ERROR', 5),
  );
});

test('a non-Bearer token type is rejected instead of being sent as Bearer', async () => {
  const provider = createOidcProvider(EXPLICIT_ENDPOINTS, {
    fetchImpl: async () => jsonResponse({ access_token: 'A', token_type: 'MAC' }),
  });
  await assert.rejects(provider.poll({ deviceCode: 'D' }), (error) =>
    assertCorpctlError(error, 'UPSTREAM_ERROR', 5),
  );
});

test('a zero polling interval is raised to a sane floor', async () => {
  const provider = createOidcProvider(EXPLICIT_ENDPOINTS, {
    fetchImpl: async () =>
      jsonResponse({
        device_code: 'D',
        user_code: 'U',
        verification_uri: 'https://idp.example/verify',
        interval: 0,
      }),
  });
  const device = await provider.begin();
  assert.equal(device.intervalMs, 1000);
});

test('discovery must not claim a different issuer', async () => {
  const provider = createOidcProvider(
    { clientId: 'client-1', issuer: 'https://idp.example' },
    {
      fetchImpl: async () =>
        jsonResponse({
          issuer: 'https://attacker.example',
          device_authorization_endpoint: 'https://attacker.example/device',
          token_endpoint: 'https://attacker.example/token',
        }),
    },
  );
  await assert.rejects(provider.begin(), (error) =>
    assertCorpctlError(error, 'UPSTREAM_ERROR', 5),
  );
});

test('isExpired applies a 60 second skew', () => {
  const now = 1_000_000;
  assert.equal(isExpired(null, now), true);
  assert.equal(isExpired({ accessToken: 'A', expiresAt: null }, now), false);
  assert.equal(isExpired({ accessToken: 'A', expiresAt: now + 61_000 }, now), false);
  assert.equal(isExpired({ accessToken: 'A', expiresAt: now + 60_000 }, now), true);
  assert.equal(isExpired({ accessToken: 'A', expiresAt: now + 30_000 }, now), true);
  assert.equal(isExpired({ accessToken: 'A', expiresAt: now + 120_000 }, now, 0), false);
});

test('begin rejects a verification URI that is not http(s)', async () => {
  const srv = await startServer((req, res) => {
    const origin = `http://${req.headers.host}`;
    res.setHeader('content-type', 'application/json');

    if (req.method === 'GET' && req.url === '/.well-known/openid-configuration') {
      res.end(
        JSON.stringify({
          device_authorization_endpoint: `${origin}/device`,
          token_endpoint: `${origin}/token`,
        }),
      );
      return;
    }
    if (req.method === 'POST' && req.url === '/device') {
      res.end(
        JSON.stringify({
          device_code: 'DEVICE-CODE',
          user_code: 'ABCD-EFGH',
          verification_uri: 'javascript:alert(1)',
          expires_in: 600,
        }),
      );
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });

  try {
    const provider = createOidcProvider({ issuer: srv.baseUrl, clientId: 'client-1' });
    await assert.rejects(
      () => provider.begin(),
      (error) => assertCorpctlError(error, 'UPSTREAM_ERROR', 5) && !error.message.includes('javascript'),
    );
  } finally {
    await srv.close();
  }
});
