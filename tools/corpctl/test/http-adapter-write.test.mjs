import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

import { createHttpAdapter, computeIdempotencyKey, assertWritePreconditions } from '../src/http-adapter.mjs';
import { CorpctlError } from '../src/errors.mjs';

const TOKEN = 'top-secret-token';
const BODY_SECRET = 'BODY-SECRET-BODY-SECRET';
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
    scopes: ['write:asset'],
    resources: {
      asset: {
        name: 'asset',
        path: '/assets',
        itemPath: '/assets/{id}',
        scope: 'write:asset',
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
      const chunks = [];
      req.on('error', () => {});
      res.on('error', () => {});
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        const request = {
          method: req.method,
          url: req.url,
          headers: req.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        };
        requests.push(request);
        try {
          handler(req, res, request);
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

function assertNoCredential(value) {
  const rendered = JSON.stringify(value);
  assert.ok(!rendered.includes(TOKEN), 'the credential must never be rendered');
}

test('write without confirm exits 6 and sends nothing', async () => {
  const srv = await startServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end('{"id":"a1"}');
  });
  try {
    const system = makeSystem(srv.baseUrl);
    const adapter = createHttpAdapter(system, { credential: CREDENTIAL });

    const calls = [
      () => adapter.create({ resource: 'asset', data: { name: 'Alpha' } }),
      () => adapter.update({ resource: 'asset', params: { id: 'a1' }, data: { name: 'Beta' } }),
      () => adapter.delete({ resource: 'asset', params: { id: 'a1' } }),
    ];

    for (const call of calls) {
      await assert.rejects(call, (error) => {
        assert.equal(error.code, 'CONFIRMATION_REQUIRED');
        assert.equal(error.exitCode, 6);
        assert.ok(!error.message.includes(TOKEN));
        return true;
      });
    }

    assert.equal(srv.requests.length, 0, 'unconfirmed writes must not reach upstream');
  } finally {
    await srv.close();
  }
});

test('dry-run previews, redacts body token and sends nothing', async () => {
  const srv = await startServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end('{"id":"a1"}');
  });
  try {
    const system = makeSystem(srv.baseUrl);
    const adapter = createHttpAdapter(system, { credential: CREDENTIAL });
    const data = {
      name: 'Alpha',
      token: BODY_SECRET,
      nested: { secret: BODY_SECRET, keep: 'visible' },
    };

    const preview = await adapter.create({ resource: 'asset', data, dryRun: true });

    assert.equal(preview.dryRun, true);
    assert.equal(preview.method, 'POST');
    assert.equal(preview.url, `${srv.baseUrl}/api/assets`);
    assert.equal(preview.headers.Authorization, '***');
    assert.equal(preview.body.token, '***');
    assert.equal(preview.body.nested.secret, '***');
    assert.equal(preview.body.nested.keep, 'visible');
    assert.equal(preview.body.name, 'Alpha');
    assert.match(preview.idempotencyKey, /^[0-9a-f]{64}$/);
    assert.ok(!JSON.stringify(preview).includes(BODY_SECRET));
    assert.ok(!JSON.stringify(preview).includes(TOKEN));

    const updatePreview = await adapter.update({
      resource: { ...system.resources.asset, updateMethod: 'PATCH' },
      params: { id: 'a1' },
      data: { name: 'Beta' },
      dryRun: true,
    });
    assert.equal(updatePreview.method, 'PATCH');
    assert.equal(updatePreview.url, `${srv.baseUrl}/api/assets/a1`);

    const deletePreview = await adapter.delete({ resource: 'asset', params: { id: 'a1' }, dryRun: true });
    assert.equal(deletePreview.method, 'DELETE');
    assert.equal(deletePreview.url, `${srv.baseUrl}/api/assets/a1`);
    assert.equal(deletePreview.body, null);

    assert.equal(srv.requests.length, 0, 'dry-run must not reach upstream');
  } finally {
    await srv.close();
  }
});

test('confirmed write sends deterministic idempotency key and supports 204', async () => {
  const seen = [];
  const srv = await startServer((req, res, request) => {
    seen.push(request);
    if (request.method === 'POST') {
      res.statusCode = 201;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ id: 'created-1' }));
      return;
    }
    if (request.method === 'PATCH') {
      res.statusCode = 200;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ id: 'a1', updated: true }));
      return;
    }
    if (request.method === 'DELETE') {
      res.statusCode = 205;
      res.end();
      return;
    }
    res.statusCode = 204;
    res.end();
  });
  try {
    const system = makeSystem(srv.baseUrl);
    const adapter = createHttpAdapter(system, { credential: CREDENTIAL });
    const data = { name: 'Alpha' };
    const expectedCreateKey = computeIdempotencyKey({
      system: 'cmdb',
      resource: 'asset',
      verb: 'create',
      method: 'POST',
      target: '/api/assets',
      body: data,
      actor: 'alice',
    });

    const created = await adapter.create({
      resource: 'asset',
      data,
      confirm: true,
      actor: 'alice',
    });
    assert.equal(created.data.id, 'created-1');
    assert.equal(created.id, 'created-1');
    assert.equal(created.idempotencyKey, expectedCreateKey);
    assert.equal(seen[0].method, 'POST');
    assert.equal(seen[0].url, '/api/assets');
    assert.equal(seen[0].headers['idempotency-key'], expectedCreateKey);
    assert.equal(seen[0].headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(seen[0].headers['content-type'], 'application/json');
    assert.deepEqual(JSON.parse(seen[0].body), data);

    const repeated = await adapter.create({ resource: 'asset', data, confirm: true, actor: 'alice' });
    assert.equal(repeated.idempotencyKey, expectedCreateKey, 'derived key must be deterministic');
    assert.equal(seen[1].headers['idempotency-key'], expectedCreateKey);

    const updated = await adapter.update({
      resource: { ...system.resources.asset, updateMethod: 'PATCH' },
      params: { id: 'a1' },
      data: { name: 'Beta' },
      confirm: true,
      idempotencyKey: 'explicit-key-1',
    });
    assert.equal(seen[2].method, 'PATCH');
    assert.equal(seen[2].url, '/api/assets/a1');
    assert.equal(seen[2].headers['idempotency-key'], 'explicit-key-1');
    assert.equal(updated.idempotencyKey, 'explicit-key-1');
    assert.equal(updated.id, 'a1');

    const deleted = await adapter.delete({
      resource: 'asset',
      params: { id: 'a1' },
      confirm: true,
      idempotencyKey: 'explicit-key-2',
    });
    assert.equal(seen[3].method, 'DELETE');
    assert.equal(seen[3].url, '/api/assets/a1');
    assert.equal(seen[3].headers['idempotency-key'], 'explicit-key-2');
    assert.equal(deleted.data, null);
    assert.equal(deleted.id, 'a1');

    for (const result of [created, updated, deleted]) assertNoCredential(result);
    for (const request of seen) assert.ok(!String(request.url).includes(TOKEN));
  } finally {
    await srv.close();
  }
});

test('read-only and missing scope refuse writes', async () => {
  const srv = await startServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end('{"id":"a1"}');
  });
  try {
    const readOnlySystem = makeSystem(srv.baseUrl, {
      resources: {
        asset: { ...makeSystem(srv.baseUrl).resources.asset, readOnly: true },
      },
    });
    const readOnlyAdapter = createHttpAdapter(readOnlySystem, { credential: CREDENTIAL });
    for (const [verb, input] of [
      ['create', { resource: 'asset', data: { name: 'x' }, confirm: true }],
      ['update', { resource: 'asset', params: { id: 'a1' }, data: { name: 'x' }, confirm: true }],
      ['delete', { resource: 'asset', params: { id: 'a1' }, confirm: true }],
    ]) {
      await assert.rejects(
        () => readOnlyAdapter[verb](input),
        (error) => error.code === 'READ_ONLY' && error.exitCode === 3,
      );
    }

    const wrongScopeSystem = makeSystem(srv.baseUrl, {
      resources: {
        asset: { ...makeSystem(srv.baseUrl).resources.asset, scope: 'write:other' },
      },
    });
    const wrongScopeAdapter = createHttpAdapter(wrongScopeSystem, { credential: CREDENTIAL });
    await assert.rejects(
      () => wrongScopeAdapter.create({ resource: 'asset', data: {}, confirm: true }),
      (error) => error.code === 'FORBIDDEN' && error.exitCode === 3,
    );

    const missingScopeSystem = makeSystem(srv.baseUrl, {
      resources: {
        asset: { name: 'asset', path: '/assets', itemPath: '/assets/{id}' },
      },
    });
    const missingScopeAdapter = createHttpAdapter(missingScopeSystem, { credential: CREDENTIAL });
    await assert.rejects(
      () => missingScopeAdapter.delete({ resource: 'asset', params: { id: 'a1' }, confirm: true }),
      (error) => error.code === 'FORBIDDEN' && error.exitCode === 3,
    );

    assert.equal(srv.requests.length, 0, 'refused writes must not reach upstream');
  } finally {
    await srv.close();
  }
});

test('audit unavailable blocks write before upstream call', async () => {
  let ensureCalls = 0;
  const srv = await startServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end('{"id":"a1"}');
  });
  try {
    const system = makeSystem(srv.baseUrl);

    const throwingAudit = {
      ensureWritable() {
        ensureCalls += 1;
        throw new CorpctlError('AUDIT_UNAVAILABLE', 'Audit log is not writable', { exitCode: 1 });
      },
    };
    const blocked = createHttpAdapter(system, { credential: CREDENTIAL, audit: throwingAudit });
    await assert.rejects(
      () => blocked.create({ resource: 'asset', data: { name: 'x' }, confirm: true }),
      (error) => error.code === 'AUDIT_UNAVAILABLE' && error.exitCode === 1,
    );
    assert.equal(ensureCalls, 1);
    assert.equal(srv.requests.length, 0, 'audit failure must block the upstream call');

    const genericAudit = {
      ensureWritable() {
        throw new Error('disk full');
      },
    };
    const wrapped = createHttpAdapter(system, { credential: CREDENTIAL, audit: genericAudit });
    await assert.rejects(
      () => wrapped.delete({ resource: 'asset', params: { id: 'a1' }, confirm: true }),
      (error) => error.code === 'AUDIT_UNAVAILABLE' && error.exitCode === 1,
    );
    assert.equal(srv.requests.length, 0);

    let allowedCalls = 0;
    const writableAudit = { ensureWritable() { allowedCalls += 1; } };
    const allowed = createHttpAdapter(system, { credential: CREDENTIAL, audit: writableAudit });
    const result = await allowed.create({ resource: 'asset', data: { name: 'x' }, confirm: true });
    assert.equal(allowedCalls, 1);
    assert.equal(result.id, 'a1');
    assert.equal(srv.requests.length, 1);
  } finally {
    await srv.close();
  }
});

test('upstream write failures never leak the credential or the upstream body', async () => {
  const srv = await startServer((req, res) => {
    res.statusCode = 401;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ token: BODY_SECRET, message: BODY_SECRET }));
  });
  try {
    const system = makeSystem(srv.baseUrl);
    const adapter = createHttpAdapter(system, { credential: CREDENTIAL });

    await assert.rejects(
      () => adapter.create({ resource: 'asset', data: { name: 'x' }, confirm: true }),
      (error) => {
        assert.equal(error.code, 'AUTH_FAILED');
        assert.equal(error.exitCode, 3);
        assert.ok(!error.message.includes(TOKEN));
        assert.ok(!error.message.includes(BODY_SECRET));
        assert.ok(!String(error).includes(TOKEN));
        assert.ok(!JSON.stringify(error.details ?? {}).includes(BODY_SECRET));
        return true;
      },
    );
  } finally {
    await srv.close();
  }
});

test('computeIdempotencyKey is stable across argument order', () => {
  const first = computeIdempotencyKey({
    system: 'cmdb',
    resource: 'asset',
    verb: 'create',
    body: { name: 'Alpha' },
    actor: 'alice',
  });
  const second = computeIdempotencyKey({
    actor: 'alice',
    body: { name: 'Alpha' },
    verb: 'create',
    resource: 'asset',
    system: 'cmdb',
  });
  assert.equal(first, second);
  assert.match(first, /^[0-9a-f]{64}$/);
  assert.notEqual(
    first,
    computeIdempotencyKey({ system: 'cmdb', resource: 'asset', verb: 'create', body: { name: 'Beta' }, actor: 'alice' }),
  );
  assert.notEqual(
    first,
    computeIdempotencyKey({ system: 'cmdb', resource: 'asset', verb: 'update', body: { name: 'Alpha' }, actor: 'alice' }),
  );
});

test('dry-run preview masks sensitive query parameters in the URL', async () => {
  const srv = await startServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end('{"id":"a1"}');
  });
  try {
    const system = makeSystem(srv.baseUrl);
    const adapter = createHttpAdapter(system, { credential: CREDENTIAL });
    const secret = 'QUERY-SECRET-VALUE';

    const preview = await adapter.create({
      resource: 'asset',
      data: { name: 'Alpha' },
      params: { access_token: secret, state: 'opened' },
      dryRun: true,
    });

    assert.ok(!preview.url.includes(secret), 'preview URL must not include the sensitive value');
    const url = new URL(preview.url);
    assert.equal(url.searchParams.get('access_token'), '***');
    assert.equal(url.searchParams.get('state'), 'opened');
    assert.equal(srv.requests.length, 0);
  } finally {
    await srv.close();
  }
});

test('computeIdempotencyKey is canonical across body key order and includes method and target', () => {
  const base = {
    system: 'cmdb',
    resource: 'asset',
    verb: 'create',
    actor: 'alice',
    method: 'POST',
    target: '/api/assets',
  };
  const first = computeIdempotencyKey({ ...base, body: { a: 1, b: { x: 1, y: 2 } } });
  const reordered = computeIdempotencyKey({ ...base, body: { b: { y: 2, x: 1 }, a: 1 } });
  assert.equal(first, reordered, 'object key order must not change the key');

  assert.notEqual(first, computeIdempotencyKey({ ...base, body: { a: 2, b: { x: 1, y: 2 } } }));
  assert.notEqual(first, computeIdempotencyKey({ ...base, method: 'PUT', body: { a: 1, b: { x: 1, y: 2 } } }));
  assert.notEqual(first, computeIdempotencyKey({ ...base, target: '/api/assets/a1', body: { a: 1, b: { x: 1, y: 2 } } }));
});

test('derived write keys differ per target id and keep array order significant', async () => {
  const system = makeSystem('https://cmdb.invalid');
  const adapter = createHttpAdapter(system, {});

  const first = await adapter.delete({ resource: 'asset', params: { id: 'a-1' }, dryRun: true });
  const second = await adapter.delete({ resource: 'asset', params: { id: 'a-2' }, dryRun: true });
  assert.notEqual(first.idempotencyKey, second.idempotencyKey, 'each target id needs its own key');
  assert.match(first.idempotencyKey, /^[0-9a-f]{64}$/);

  const ordered = computeIdempotencyKey({
    system: 'cmdb',
    resource: 'asset',
    verb: 'create',
    method: 'POST',
    target: '/api/assets',
    body: { tags: ['a', 'b'] },
    actor: 'alice',
  });
  const reordered = computeIdempotencyKey({
    system: 'cmdb',
    resource: 'asset',
    verb: 'create',
    method: 'POST',
    target: '/api/assets',
    body: { tags: ['b', 'a'] },
    actor: 'alice',
  });
  assert.notEqual(ordered, reordered, 'array order must stay significant');
});

test('write URLs reject dot-segment path parameters', async () => {
  const srv = await startServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end('{"id":"a1"}');
  });
  try {
    const system = makeSystem(srv.baseUrl);
    const adapter = createHttpAdapter(system, { credential: CREDENTIAL });

    await assert.rejects(
      () => adapter.delete({ resource: 'asset', params: { id: '..' }, dryRun: true }),
      (error) => error.code === 'SYSTEM_INVALID' && error.exitCode === 2,
    );

    const nested = makeSystem(srv.baseUrl, {
      resources: {
        asset: {
          name: 'asset',
          path: '/assets/{a}/children/{b}',
          itemPath: '/assets/{a}/children/{b}',
          scope: 'write:asset',
        },
      },
    });
    const nestedAdapter = createHttpAdapter(nested, { credential: CREDENTIAL });
    await assert.rejects(
      () => nestedAdapter.delete({ resource: 'asset', params: { a: '..', b: '..' }, dryRun: true }),
      (error) => error.code === 'SYSTEM_INVALID' && error.exitCode === 2,
    );

    assert.equal(srv.requests.length, 0, 'unsafe path parameters must not reach the network');
  } finally {
    await srv.close();
  }
});

test('assertWritePreconditions enforces read-only, scope, confirm and dry-run', () => {
  const writable = makeSystem('https://cmdb.invalid');
  assert.equal(
    assertWritePreconditions(writable, 'asset', { verb: 'create', confirm: true, dryRun: false }).name,
    'asset',
  );
  assert.doesNotThrow(() =>
    assertWritePreconditions(writable, 'asset', { verb: 'create', confirm: false, dryRun: true }),
  );

  assert.throws(
    () => assertWritePreconditions(writable, 'asset', { verb: 'create', confirm: false, dryRun: false }),
    (error) => error.code === 'CONFIRMATION_REQUIRED' && error.exitCode === 6,
  );

  const base = makeSystem('https://cmdb.invalid');
  const readOnly = makeSystem('https://cmdb.invalid', {
    resources: { asset: { ...base.resources.asset, readOnly: true } },
  });
  assert.throws(
    () => assertWritePreconditions(readOnly, 'asset', { verb: 'update', confirm: true, dryRun: true }),
    (error) => error.code === 'READ_ONLY' && error.exitCode === 3,
  );

  const wrongScope = makeSystem('https://cmdb.invalid', {
    resources: { asset: { ...base.resources.asset, scope: 'write:other' } },
  });
  assert.throws(
    () => assertWritePreconditions(wrongScope, 'asset', { verb: 'delete', confirm: true, dryRun: false }),
    (error) => error.code === 'FORBIDDEN' && error.exitCode === 3,
  );

  assert.throws(
    () => assertWritePreconditions(writable, 'missing', { verb: 'create', confirm: true, dryRun: false }),
    (error) => error.code === 'SYSTEM_INVALID' && error.exitCode === 2,
  );
});

test('dry-run works without a credential and derives the preview header', async () => {
  const srv = await startServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end('{"id":"a1"}');
  });
  try {
    const anonymous = makeSystem(srv.baseUrl);
    const anonymousPreview = await createHttpAdapter(anonymous).create({
      resource: 'asset',
      data: { name: 'Alpha' },
      dryRun: true,
    });
    assert.deepEqual(anonymousPreview.headers, { Authorization: '***' });

    const privateToken = makeSystem(srv.baseUrl, {
      auth: { type: 'auto', scheme: 'private-token' },
    });
    const privatePreview = await createHttpAdapter(privateToken).create({
      resource: 'asset',
      data: { name: 'Alpha' },
      dryRun: true,
    });
    assert.deepEqual(privatePreview.headers, { 'PRIVATE-TOKEN': '***' });

    const customHeader = makeSystem(srv.baseUrl, {
      auth: { type: 'auto', header: 'X-Api-Key' },
    });
    const customPreview = await createHttpAdapter(customHeader).create({
      resource: 'asset',
      data: { name: 'Alpha' },
      dryRun: true,
    });
    assert.deepEqual(customPreview.headers, { 'X-Api-Key': '***' });

    const basic = makeSystem(srv.baseUrl, { auth: { type: 'auto', scheme: 'basic' } });
    const basicPreview = await createHttpAdapter(basic).create({
      resource: 'asset',
      data: { name: 'Alpha' },
      dryRun: true,
    });
    assert.deepEqual(basicPreview.headers, { Authorization: '***' });

    assert.equal(srv.requests.length, 0, 'dry-run must not reach upstream');
  } finally {
    await srv.close();
  }
});

test('write responses honor resource idField with body.id and params.id fallbacks', async () => {
  const srv = await startServer((req, res) => {
    if (req.method === 'POST') {
      res.statusCode = 201;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ data: { iid: 42 } }));
      return;
    }
    if (req.method === 'PUT') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ id: 'body-id' }));
      return;
    }
    res.statusCode = 204;
    res.end();
  });
  try {
    const base = makeSystem(srv.baseUrl);
    const system = makeSystem(srv.baseUrl, {
      resources: { asset: { ...base.resources.asset, idField: 'data.iid' } },
    });
    const adapter = createHttpAdapter(system, { credential: CREDENTIAL });

    const created = await adapter.create({ resource: 'asset', data: { name: 'Alpha' }, confirm: true });
    assert.equal(created.id, 42, 'idField must be read before body.id');

    const updated = await adapter.update({
      resource: 'asset',
      params: { id: 'a1' },
      data: { name: 'Beta' },
      confirm: true,
    });
    assert.equal(updated.id, 'body-id', 'body.id is the next fallback');

    const deleted = await adapter.delete({ resource: 'asset', params: { id: 'a9' }, confirm: true });
    assert.equal(deleted.id, 'a9', 'params.id is the final fallback');
  } finally {
    await srv.close();
  }
});

test('delete sends an explicit JSON body to upstream', async () => {
  const srv = await startServer((req, res) => {
    res.statusCode = 204;
    res.end();
  });
  try {
    const system = makeSystem(srv.baseUrl);
    const adapter = createHttpAdapter(system, { credential: CREDENTIAL });

    const deleted = await adapter.delete({
      resource: 'asset',
      params: { id: 'a1' },
      data: { reason: 'stale' },
      confirm: true,
    });

    assert.equal(deleted.id, 'a1');
    assert.equal(srv.requests.length, 1);
    const [request] = srv.requests;
    assert.equal(request.method, 'DELETE');
    assert.equal(request.headers['content-type'], 'application/json');
    assert.deepEqual(JSON.parse(request.body), { reason: 'stale' });
    assert.equal(request.headers['idempotency-key'], deleted.idempotencyKey);
  } finally {
    await srv.close();
  }
});
