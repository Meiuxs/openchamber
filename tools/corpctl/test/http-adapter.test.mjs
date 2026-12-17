import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

import { createHttpAdapter } from '../src/http-adapter.mjs';

const TOKEN = 'top-secret-token';
const CREDENTIAL = {
  token: TOKEN,
  mode: 'env',
  headerName: 'Authorization',
  headerValue: `Bearer ${TOKEN}`,
};

function makeSystem(baseUrl, overrides = {}) {
  return {
    id: 'cmdb',
    name: 'CMDB',
    mode: 'http',
    baseUrl: `${baseUrl}/api`,
    allowLoopback: true,
    scopes: ['read:asset', 'write:asset'],
    resources: {
      asset: {
        path: '/assets',
        itemPath: '/assets/{id}',
        searchPath: '/assets/search',
        itemsField: 'data.items',
        idField: 'id',
        limitParam: 'pageSize',
        cursorParam: 'cursor',
        scope: 'read:asset',
        readOnly: false,
      },
    },
    ...overrides,
  };
}

function startServer(handler) {
  return new Promise((resolve, reject) => {
    const requests = [];
    const server = createServer((req, res) => {
      requests.push({ method: req.method, url: req.url, headers: req.headers });
      req.on('error', () => {});
      res.on('error', () => {});
      try {
        handler(req, res);
      } catch {
        res.statusCode = 500;
        res.end('handler error');
      }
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

test('list keeps the /api base, sends auth and pagination, and projects fields', async () => {
  const srv = await startServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify({
        data: {
          items: [
            { id: 'a1', name: 'Alpha', token: 'ITEM-SECRET' },
            { id: 'a2', name: 'Beta' },
          ],
        },
        nextCursor: 'cursor-1',
      }),
    );
  });
  try {
    const system = makeSystem(srv.baseUrl);
    const adapter = createHttpAdapter(system, { credential: CREDENTIAL });

    const result = await adapter.list({
      resource: system.resources.asset,
      params: { state: 'opened' },
      limit: 5,
      fields: ['id', 'name'],
      timeoutMs: 2000,
    });

    assert.equal(srv.requests.length, 1);
    const request = srv.requests[0];
    assert.equal(request.method, 'GET');
    assert.match(request.url, /^\/api\/assets/);
    const url = new URL(request.url, srv.baseUrl);
    assert.equal(url.searchParams.get('state'), 'opened');
    assert.equal(url.searchParams.get('pageSize'), '5');
    assert.equal(request.headers.authorization, `Bearer ${TOKEN}`);
    assert.deepEqual(result.items, [
      { id: 'a1', name: 'Alpha' },
      { id: 'a2', name: 'Beta' },
    ]);
    assert.equal(result.nextCursor, 'cursor-1');
    assert.equal(result.truncated, false);
  } finally {
    await srv.close();
  }
});

test('maps 401 and 500 without leaking the token or the upstream body', async () => {
  const srv = await startServer((req, res) => {
    if (req.url.startsWith('/api/assets/401')) {
      res.statusCode = 401;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ token: 'LEAK-BODY-TOKEN', message: 'unauthorized' }));
      return;
    }
    res.statusCode = 500;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ secret: 'LEAK-BODY-TOKEN' }));
  });
  try {
    const system = makeSystem(srv.baseUrl);
    const adapter = createHttpAdapter(system, { credential: CREDENTIAL });

    for (const [id, code, exitCode] of [
      ['401', 'AUTH_FAILED', 3],
      ['500', 'UPSTREAM_ERROR', 5],
    ]) {
      await assert.rejects(
        () => adapter.get({ resource: system.resources.asset, params: { id }, timeoutMs: 2000 }),
        (error) => {
          assert.equal(error.code, code);
          assert.equal(error.exitCode, exitCode);
          assert.ok(!error.message.includes(TOKEN), 'message must not include the credential');
          assert.ok(!error.message.includes('LEAK-BODY-TOKEN'), 'message must not include the upstream body');
          assert.ok(!String(error).includes(TOKEN), 'string form must not include the credential');
          return true;
        },
      );
    }
  } finally {
    await srv.close();
  }
});

test('truncates upstream items to limit and propagates the cursor', async () => {
  const items = Array.from({ length: 1000 }, (_, index) => ({ id: `a${index}` }));
  const srv = await startServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data: { items }, next_cursor: 'next-page' }));
  });
  try {
    const system = makeSystem(srv.baseUrl);
    const adapter = createHttpAdapter(system, { credential: CREDENTIAL });

    const result = await adapter.list({
      resource: system.resources.asset,
      limit: 5,
      timeoutMs: 2000,
    });

    assert.equal(result.items.length, 5);
    assert.equal(result.truncated, true);
    assert.equal(result.nextCursor, 'next-page');
  } finally {
    await srv.close();
  }
});

test('rejects forbidden fields, unsafe paths, redirects, and loopback by default', async () => {
  let calls = 0;
  const srv = await startServer((req, res) => {
    calls += 1;
    if (req.url === '/api/assets/redirect') {
      res.statusCode = 302;
      res.setHeader('location', 'http://evil.invalid/steal');
      res.end();
      return;
    }
    res.setHeader('content-type', 'application/json');
    res.end('{"data":{"items":[]}}');
  });
  try {
    const system = makeSystem(srv.baseUrl);
    const adapter = createHttpAdapter(system, { credential: CREDENTIAL });

    await assert.rejects(
      () =>
        adapter.list({
          resource: system.resources.asset,
          limit: 5,
          fields: ['id', 'token'],
          timeoutMs: 2000,
        }),
      (error) => error.code === 'FIELDS_FORBIDDEN' && error.exitCode === 2,
    );
    assert.equal(calls, 0, 'field rejection must happen before any request');

    await assert.rejects(
      () =>
        adapter.list({
          resource: { ...system.resources.asset, path: 'https://evil.invalid/assets' },
          limit: 5,
          timeoutMs: 2000,
        }),
      (error) => error.code === 'SYSTEM_INVALID' && error.exitCode === 2,
    );
    assert.equal(calls, 0, 'unsafe path must not reach the network');

    await assert.rejects(
      () => adapter.get({ resource: system.resources.asset, params: { id: 'redirect' }, timeoutMs: 2000 }),
      (error) => error.code === 'UPSTREAM_ERROR' && error.exitCode === 5,
    );
    assert.equal(calls, 1);

    const strictSystem = makeSystem(srv.baseUrl, { allowLoopback: false });
    const strictAdapter = createHttpAdapter(strictSystem, { credential: CREDENTIAL });
    await assert.rejects(
      () =>
        strictAdapter.list({
          resource: strictSystem.resources.asset,
          limit: 5,
          timeoutMs: 2000,
        }),
      (error) => error.code === 'UPSTREAM_ERROR' && error.exitCode === 5,
    );
    assert.equal(calls, 1, 'loopback rejection must happen before any request');
  } finally {
    await srv.close();
  }
});

test('health keeps the base path, sends GET, and truncates non-JSON bodies', async () => {
  const srv = await startServer((req, res) => {
    if (req.url === '/api/assets/text') {
      res.setHeader('content-type', 'text/plain; charset=utf-8');
      res.end('x'.repeat(5000));
      return;
    }
    if (req.url === '/api/assets/slow') {
      setTimeout(() => {
        res.statusCode = 200;
        res.end('{}');
      }, 300);
      return;
    }
    res.setHeader('content-type', 'application/json');
    res.end('{"status":"ok"}');
  });
  try {
    const system = makeSystem(srv.baseUrl);
    const adapter = createHttpAdapter(system, { credential: CREDENTIAL });

    const health = await adapter.health();
    assert.equal(health.status, 'ok');
    assert.equal(typeof health.latencyMs, 'number');
    assert.ok(health.latencyMs >= 0);
    assert.equal(srv.requests[0].method, 'GET');
    assert.equal(srv.requests[0].url, '/api/health');

    const custom = makeSystem(srv.baseUrl, { healthPath: '/ping' });
    await createHttpAdapter(custom, { credential: CREDENTIAL }).health();
    assert.equal(srv.requests[1].url, '/api/ping');

    const text = await adapter.get({
      resource: system.resources.asset,
      params: { id: 'text' },
      timeoutMs: 2000,
    });
    assert.equal(typeof text, 'string');
    assert.equal(text.length, 4000);

    await assert.rejects(
      () =>
        adapter.get({
          resource: system.resources.asset,
          params: { id: 'slow' },
          timeoutMs: 50,
        }),
      (error) => error.code === 'TIMEOUT' && error.exitCode === 5 && error.retryable === true,
    );
  } finally {
    await srv.close();
  }
});

test('get, search, and describe follow the fixed shape', async () => {
  let calls = 0;
  const srv = await startServer((req, res) => {
    calls += 1;
    if (req.url.startsWith('/api/assets/search')) {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ data: { items: [{ id: 's1', name: 'Alpha' }] }, meta: { nextCursor: 'm1' } }));
      return;
    }
    if (req.url.startsWith('/api/assets/missing')) {
      res.statusCode = 404;
      res.end('{}');
      return;
    }
    if (req.url.startsWith('/api/assets/limited')) {
      res.statusCode = 429;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ token: 'LEAK-BODY-TOKEN' }));
      return;
    }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ id: 'a1', name: 'Alpha', token: 'ITEM-SECRET' }));
  });
  try {
    const system = makeSystem(srv.baseUrl);
    const adapter = createHttpAdapter(system, { credential: CREDENTIAL });

    const item = await adapter.get({
      resource: system.resources.asset,
      params: { id: 'a1' },
      fields: ['id', 'name'],
      timeoutMs: 2000,
    });
    assert.deepEqual(item, { id: 'a1', name: 'Alpha' });

    const search = await adapter.search({
      resource: system.resources.asset,
      params: { q: 'alpha' },
      limit: 10,
      timeoutMs: 2000,
    });
    matchAndNext(search, 1, 'm1');
    assert.match(srv.requests[1].url, /^\/api\/assets\/search\?/);
    assert.equal(new URL(srv.requests[1].url, srv.baseUrl).searchParams.get('q'), 'alpha');

    const described = await adapter.describe();
    assert.equal(described.system.id, 'cmdb');
    assert.deepEqual(
      described.resources.map((entry) => entry.name),
      ['asset'],
    );
    const asset = described.resources[0];
    assert.deepEqual(asset.verbs, ['list', 'get', 'search', 'create', 'update', 'delete']);
    assert.deepEqual(asset.scopes, ['read:asset']);
    assert.equal(asset.readOnly, false);
    assert.equal(calls, 2, 'describe must not reach the network');

    await assert.rejects(
      () => adapter.get({ resource: system.resources.asset, params: { id: 'missing' }, timeoutMs: 2000 }),
      (error) => error.code === 'NOT_FOUND' && error.exitCode === 4,
    );

    await assert.rejects(
      () => adapter.get({ resource: system.resources.asset, params: { id: 'limited' }, timeoutMs: 2000 }),
      (error) =>
        error.code === 'RATE_LIMITED' &&
        error.exitCode === 5 &&
        error.retryable === true &&
        !error.message.includes('LEAK-BODY-TOKEN'),
    );
  } finally {
    await srv.close();
  }
});

function matchAndNext(result, length, cursor) {
  assert.equal(result.items.length, length);
  assert.equal(result.truncated, false);
  assert.equal(result.nextCursor, cursor);
}

test('rejects dot-segment path parameters before building a request', async () => {
  const srv = await startServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end('{"data":{"items":[]}}');
  });
  try {
    const system = makeSystem(srv.baseUrl);
    const adapter = createHttpAdapter(system, { credential: CREDENTIAL });

    for (const id of ['..', '.', '']) {
      await assert.rejects(
        () => adapter.get({ resource: system.resources.asset, params: { id }, timeoutMs: 2000 }),
        (error) => error.code === 'SYSTEM_INVALID' && error.exitCode === 2,
      );
    }

    const nested = makeSystem(srv.baseUrl, {
      resources: {
        asset: {
          name: 'asset',
          path: '/groups/{group}/children/{child}',
          itemsField: 'data.items',
        },
      },
    });
    const nestedAdapter = createHttpAdapter(nested, { credential: CREDENTIAL });
    await assert.rejects(
      () =>
        nestedAdapter.list({
          resource: 'asset',
          params: { group: '..', child: '..' },
          timeoutMs: 2000,
        }),
      (error) => error.code === 'SYSTEM_INVALID' && error.exitCode === 2,
    );
    await assert.rejects(
      () =>
        nestedAdapter.list({
          resource: 'asset',
          params: { group: 'g1', child: '..' },
          timeoutMs: 2000,
        }),
      (error) => error.code === 'SYSTEM_INVALID' && error.exitCode === 2,
    );

    assert.equal(srv.requests.length, 0, 'unsafe path parameters must not reach the network');
  } finally {
    await srv.close();
  }
});

test('defaults pagination parameter names and honors explicit opt-out', async () => {
  const seen = [];
  const srv = await startServer((req, res) => {
    seen.push(req.url);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ items: [] }));
  });
  try {
    const defaults = makeSystem(srv.baseUrl, {
      resources: { asset: { name: 'asset', path: '/assets', itemsField: 'items' } },
    });
    const defaultAdapter = createHttpAdapter(defaults, { credential: CREDENTIAL });
    await defaultAdapter.list({ resource: 'asset', limit: 7, cursor: 'c1', timeoutMs: 2000 });
    let url = new URL(seen[0], srv.baseUrl);
    assert.equal(url.searchParams.get('limit'), '7');
    assert.equal(url.searchParams.get('cursor'), 'c1');

    const custom = makeSystem(srv.baseUrl, {
      resources: {
        asset: { name: 'asset', path: '/assets', itemsField: 'items', cursorParam: 'page' },
      },
    });
    const customAdapter = createHttpAdapter(custom, { credential: CREDENTIAL });
    await customAdapter.list({ resource: 'asset', limit: 3, cursor: '2', timeoutMs: 2000 });
    url = new URL(seen[1], srv.baseUrl);
    assert.equal(url.searchParams.get('limit'), '3');
    assert.equal(url.searchParams.get('page'), '2');

    const disabled = makeSystem(srv.baseUrl, {
      resources: {
        asset: {
          name: 'asset',
          path: '/assets',
          itemsField: 'items',
          limitParam: null,
          cursorParam: false,
        },
      },
    });
    const disabledAdapter = createHttpAdapter(disabled, { credential: CREDENTIAL });
    await disabledAdapter.list({ resource: 'asset', limit: 5, cursor: '2', timeoutMs: 2000 });
    url = new URL(seen[2], srv.baseUrl);
    assert.equal(url.searchParams.has('limit'), false);
    assert.equal(url.searchParams.has('cursor'), false);
  } finally {
    await srv.close();
  }
});

test('Link rel=next becomes a cursor value, not a raw URL', async () => {
  const srv = await startServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url.includes('page=2')) {
      res.end(JSON.stringify({ items: [] }));
      return;
    }
    const origin = `http://${req.headers.host}`;
    res.setHeader('link', `<${origin}/api/projects/1/merge_requests?page=2>; rel="next"`);
    res.end(JSON.stringify({ items: [{ id: 'm1' }] }));
  });
  try {
    const system = makeSystem(srv.baseUrl, {
      resources: {
        mr: {
          name: 'mr',
          path: '/projects/1/merge_requests',
          itemsField: 'items',
          cursorParam: 'page',
        },
      },
    });
    const adapter = createHttpAdapter(system, { credential: CREDENTIAL });

    const result = await adapter.list({ resource: 'mr', limit: 5, timeoutMs: 2000 });
    assert.equal(result.nextCursor, '2');
    assert.equal(result.items.length, 1);

    await adapter.list({
      resource: 'mr',
      limit: 5,
      cursor: result.nextCursor,
      timeoutMs: 2000,
    });
    const second = new URL(srv.requests[1].url, srv.baseUrl);
    assert.equal(second.searchParams.get('page'), '2');
    assert.deepEqual(second.searchParams.getAll('page'), ['2']);
  } finally {
    await srv.close();
  }
});

test('Link without the cursor parameter only returns a same-origin next URL', async () => {
  const srv = await startServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    const origin = `http://${req.headers.host}`;
    if (req.url.includes('cross=1')) {
      res.setHeader('link', '<https://evil.invalid/next?cursor=CROSS-SECRET>; rel="next"');
    } else {
      res.setHeader('link', `<${origin}/api/assets/next?after=xyz>; rel="next"`);
    }
    res.end(JSON.stringify({ data: { items: [] } }));
  });
  try {
    const system = makeSystem(srv.baseUrl);
    const adapter = createHttpAdapter(system, { credential: CREDENTIAL });

    const sameOrigin = await adapter.list({ resource: system.resources.asset, limit: 5, timeoutMs: 2000 });
    assert.equal(sameOrigin.nextCursor, `${srv.baseUrl}/api/assets/next?after=xyz`);

    const crossOrigin = await adapter.list({
      resource: system.resources.asset,
      limit: 5,
      params: { cross: 1 },
      timeoutMs: 2000,
    });
    assert.equal(crossOrigin.nextCursor, null);
  } finally {
    await srv.close();
  }
});

test('X-Next-Page and X-Page headers seed the cursor', async () => {
  let mode = 'next';
  const srv = await startServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (mode === 'next') res.setHeader('x-next-page', '3');
    else if (mode === 'page') res.setHeader('x-page', '4');
    else res.setHeader('x-next-page', '');
    res.end(JSON.stringify({ items: [] }));
  });
  try {
    const system = makeSystem(srv.baseUrl, {
      resources: { asset: { name: 'asset', path: '/assets', itemsField: 'items' } },
    });
    const adapter = createHttpAdapter(system, { credential: CREDENTIAL });

    assert.equal((await adapter.list({ resource: 'asset', limit: 5, timeoutMs: 2000 })).nextCursor, '3');
    mode = 'page';
    assert.equal((await adapter.list({ resource: 'asset', limit: 5, timeoutMs: 2000 })).nextCursor, '5');
    mode = 'empty';
    assert.equal((await adapter.list({ resource: 'asset', limit: 5, timeoutMs: 2000 })).nextCursor, null);
  } finally {
    await srv.close();
  }
});

test('list and search treat 204 and empty bodies as empty pages', async () => {
  const srv = await startServer((req, res) => {
    res.statusCode = 204;
    res.end();
  });
  try {
    const system = makeSystem(srv.baseUrl);
    const adapter = createHttpAdapter(system, { credential: CREDENTIAL });

    assert.deepEqual(
      await adapter.list({ resource: system.resources.asset, limit: 5, timeoutMs: 2000 }),
      { items: [], nextCursor: null, truncated: false },
    );
    assert.deepEqual(
      await adapter.search({ resource: system.resources.asset, limit: 5, timeoutMs: 2000 }),
      { items: [], nextCursor: null, truncated: false },
    );
  } finally {
    await srv.close();
  }
});

test('field projection rejects prototype-polluting segments', async () => {
  const srv = await startServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end('{"data":{"items":[{"id":"a1"}]}}');
  });
  try {
    const system = makeSystem(srv.baseUrl);
    const adapter = createHttpAdapter(system, { credential: CREDENTIAL });

    for (const field of ['__proto__.polluted', 'constructor.prototype.polluted', 'prototype.polluted']) {
      await assert.rejects(
        () => adapter.list({ resource: system.resources.asset, limit: 5, fields: [field] }),
        (error) => error.code === 'FIELDS_FORBIDDEN' && error.exitCode === 2,
      );
    }

    const probe = {};
    assert.equal(probe.polluted, undefined);
    assert.equal(srv.requests.length, 0, 'rejected fields must not reach the network');
  } finally {
    await srv.close();
  }
});

test('loopback detection ignores a trailing dot in the hostname', async () => {
  let calls = 0;
  const system = {
    id: 'cmdb',
    name: 'CMDB',
    mode: 'http',
    baseUrl: 'https://localhost./api',
    allowLoopback: false,
    scopes: ['read:asset'],
    resources: {
      asset: { path: '/assets', itemsField: 'items', scope: 'read:asset' },
    },
  };
  const adapter = createHttpAdapter(system, {
    fetchImpl: () => {
      calls += 1;
      throw new Error('network must not be reached');
    },
  });

  await assert.rejects(
    () => adapter.list({ resource: 'asset', limit: 5, timeoutMs: 1000 }),
    (error) => error.code === 'UPSTREAM_ERROR' && error.exitCode === 5,
  );
  assert.equal(calls, 0, 'loopback rejection must happen before any request');
});

test('health applies the request timeout', async () => {
  const srv = await startServer((req, res) => {
    setTimeout(() => {
      res.setHeader('content-type', 'application/json');
      res.end('{"status":"ok"}');
    }, 400);
  });
  try {
    const system = makeSystem(srv.baseUrl);
    const adapter = createHttpAdapter(system, { credential: CREDENTIAL });

    await assert.rejects(
      () => adapter.health({ timeoutMs: 50 }),
      (error) => error.code === 'TIMEOUT' && error.exitCode === 5 && error.retryable === true,
    );
    assert.equal(srv.requests.length, 1);
  } finally {
    await srv.close();
  }
});

test('resource lookup refuses inherited object properties', async () => {
  const system = makeSystem('https://cmdb.invalid');
  const adapter = createHttpAdapter(system, { credential: CREDENTIAL });

  for (const name of ['constructor', 'toString', 'hasOwnProperty']) {
    await assert.rejects(
      () => adapter.list({ resource: name, limit: 5, timeoutMs: 1000 }),
      (error) => error.code === 'SYSTEM_INVALID' && error.exitCode === 2,
    );
  }
});
