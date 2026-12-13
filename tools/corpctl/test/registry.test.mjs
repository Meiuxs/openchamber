import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { defaultRegistryPath, loadRegistry, resolveSystem } from '../src/registry.mjs';

function registryFrom(system, extra = {}) {
  return () => JSON.stringify({ version: 1, systems: [system], ...extra });
}

function validSystem(overrides = {}) {
  return {
    id: 'x1',
    name: 'X',
    mode: 'http',
    baseUrl: 'https://x.internal',
    resources: { a: { path: '/a', itemPath: '/a/{id}' } },
    ...overrides,
  };
}

test('loads valid systems and isolates invalid ones', () => {
  const { systems, errors } = loadRegistry({
    file: 'ignored',
    readFile: () =>
      JSON.stringify({
        version: 1,
        systems: [
          {
            id: 'cmdb',
            name: 'CMDB',
            mode: 'http',
            baseUrl: 'https://cmdb.corp.internal/api',
            scopes: ['read:asset'],
            resources: { asset: { path: '/assets', itemPath: '/assets/{id}' } },
          },
          { id: 'Bad Id', name: 'x', mode: 'http', baseUrl: 'http://insecure.internal', resources: {} },
        ],
      }),
  });

  assert.equal(systems.size, 1);
  assert.ok(systems.has('cmdb'));
  assert.equal(errors.length, 1);
  assert.equal(errors[0].id, 'Bad Id');
});

test('readOnlyByDefault does not make resources read-only', () => {
  const { systems } = loadRegistry({
    readFile: registryFrom(validSystem({ readOnlyByDefault: true })),
  });

  assert.equal(systems.get('x1').resources.a.readOnly, false);
  assert.equal(systems.get('x1').readOnlyByDefault, true);
});

test('rejects path traversal, backslashes, query fragments, and absolute URLs', () => {
  for (const path of ['//evil/x', '/a/../b', '/a\\b', 'https://evil/x', '/a?x=1', '/a#frag']) {
    const { systems } = loadRegistry({
      readFile: registryFrom(validSystem({ resources: { a: { path } } })),
    });
    assert.equal(systems.size, 0, `expected path ${JSON.stringify(path)} to be rejected`);
  }
});

test('rejects invalid itemPath and searchPath templates too', () => {
  for (const field of ['itemPath', 'searchPath']) {
    const { systems } = loadRegistry({
      readFile: registryFrom(validSystem({ resources: { a: { path: '/a', [field]: '/a/../b' } } })),
    });
    assert.equal(systems.size, 0, `expected ${field} traversal to be rejected`);
  }
});

test('plain HTTP requires allowInsecure and loopback requires allowLoopback', () => {
  const load = (system) => loadRegistry({ readFile: registryFrom(system) });

  assert.equal(load(validSystem({ baseUrl: 'http://insecure.internal/api' })).systems.size, 0);
  assert.equal(
    load(validSystem({ baseUrl: 'http://insecure.internal/api', allowInsecure: true })).systems.size,
    1,
  );

  assert.equal(load(validSystem({ baseUrl: 'https://127.0.0.1/api' })).systems.size, 0);
  assert.equal(
    load(validSystem({ baseUrl: 'https://127.0.0.1/api', allowLoopback: true })).systems.size,
    1,
  );

  // allowInsecure alone must not authorize a loopback host.
  assert.equal(
    load(validSystem({ baseUrl: 'http://127.0.0.1/api', allowInsecure: true })).systems.size,
    0,
  );

  for (const baseUrl of ['https://localhost/api', 'https://[::1]/api', 'https://169.254.1.1/api']) {
    assert.equal(load(validSystem({ baseUrl })).systems.size, 0, `expected ${baseUrl} to be rejected`);
  }
  assert.equal(
    load(validSystem({ baseUrl: 'https://169.254.1.1/api', allowLoopback: true })).systems.size,
    1,
  );
});

test('duplicate ids mark every occurrence as an error', () => {
  const { systems, errors } = loadRegistry({
    readFile: () =>
      JSON.stringify({
        version: 1,
        systems: [validSystem({ id: 'dup' }), validSystem({ id: 'dup' }), validSystem({ id: 'other' })],
      }),
  });

  assert.equal(systems.size, 1);
  assert.ok(systems.has('other'));
  assert.ok(errors.some((error) => error.id === 'dup'));
});

test('malformed registry JSON throws REGISTRY_INVALID with exit code 2', () => {
  assert.throws(
    () => loadRegistry({ file: 'broken', readFile: () => '{not json' }),
    (error) => error.code === 'REGISTRY_INVALID' && error.exitCode === 2,
  );
  assert.throws(
    () => loadRegistry({ readFile: () => JSON.stringify({ version: 1 }) }),
    (error) => error.code === 'REGISTRY_INVALID' && error.exitCode === 2,
  );
});

test('resolveSystem distinguishes invalid from unknown systems', () => {
  const registry = loadRegistry({
    readFile: () =>
      JSON.stringify({
        version: 1,
        systems: [
          validSystem({ id: 'good' }),
          validSystem({ id: 'bad', baseUrl: 'http://insecure.internal' }),
        ],
      }),
  });

  assert.equal(resolveSystem(registry, 'good').id, 'good');
  assert.throws(
    () => resolveSystem(registry, 'missing'),
    (error) => error.code === 'SYSTEM_NOT_FOUND' && error.exitCode === 4,
  );
  assert.throws(
    () => resolveSystem(registry, 'bad'),
    (error) => error.code === 'SYSTEM_INVALID' && error.exitCode === 2,
  );
});

test('defaultRegistryPath is user-level on every platform', () => {
  const win = defaultRegistryPath({
    platform: 'win32',
    env: { APPDATA: 'C:/Users/u/AppData/Roaming' },
    home: 'C:/Users/u',
  });
  assert.match(win, /CorpCtl/);
  assert.match(win, /registry\.json$/);

  const linux = defaultRegistryPath({ platform: 'linux', env: {}, home: '/home/u' });
  assert.match(linux, /\.config\/corpctl/);
  assert.match(linux, /registry\.json$/);

  const darwin = defaultRegistryPath({ platform: 'darwin', env: {}, home: '/Users/u' });
  assert.match(darwin, /Application Support\/CorpCtl/);
  assert.match(darwin, /registry\.json$/);
});

test('rejects loopback variants with trailing dots and IPv4-mapped IPv6 hosts', () => {
  const load = (system) => loadRegistry({ readFile: registryFrom(system) });

  for (const baseUrl of [
    'https://[::ffff:127.0.0.1]/api',
    'https://[::ffff:7f00:1]/api',
    'https://[::ffff:a9fe:101]/api',
    'https://localhost./api',
    'https://127.0.0.1./api',
  ]) {
    assert.equal(load(validSystem({ baseUrl })).systems.size, 0, `expected ${baseUrl} to be rejected`);
  }

  for (const baseUrl of [
    'https://[::ffff:127.0.0.1]/api',
    'https://[::ffff:7f00:1]/api',
    'https://localhost./api',
    'https://127.0.0.1./api',
  ]) {
    assert.equal(
      load(validSystem({ baseUrl, allowLoopback: true })).systems.size,
      1,
      `expected ${baseUrl} to load with allowLoopback`,
    );
  }
});

test('rejects non-boolean readOnly instead of silently treating it as false', () => {
  for (const readOnly of ['true', 1, 'yes']) {
    const registry = loadRegistry({
      readFile: registryFrom(validSystem({ resources: { a: { path: '/a', readOnly } } })),
    });
    assert.equal(
      registry.systems.size,
      0,
      `expected readOnly=${JSON.stringify(readOnly)} to be rejected`,
    );
    assert.equal(registry.errors.length, 1);
    assert.equal(registry.errors[0].id, 'x1');
    assert.match(registry.errors[0].message, /readOnly/);
    assert.throws(
      () => resolveSystem(registry, 'x1'),
      (error) => error.code === 'SYSTEM_INVALID' && error.exitCode === 2,
    );
  }
});

test('validates updateMethod against an uppercase whitelist', () => {
  const load = (updateMethod) =>
    loadRegistry({
      readFile: registryFrom(validSystem({ resources: { a: { path: '/a', updateMethod } } })),
    });

  for (const method of ['PUT', 'PATCH', 'POST', 'DELETE', 'put', 'patch']) {
    const { systems } = load(method);
    assert.equal(systems.size, 1, `expected updateMethod=${method} to be accepted`);
    assert.equal(systems.get('x1').resources.a.updateMethod, method.toUpperCase());
  }

  for (const method of ['GET', 'TRACE', 'CONNECT', 'putt', '']) {
    assert.equal(
      load(method).systems.size,
      0,
      `expected updateMethod=${JSON.stringify(method)} to be rejected`,
    );
  }
});

test('validates healthPath like a resource path', () => {
  const load = (healthPath) =>
    loadRegistry({ readFile: registryFrom(validSystem({ healthPath })) });

  assert.equal(load('/health').systems.size, 1);
  assert.equal(load('/api/v1/health').systems.size, 1);

  for (const healthPath of [
    'health',
    '//evil',
    '/a/../b',
    '/a\\b',
    '/a?x=1',
    '/a#frag',
    'https://evil/health',
    '/a/%2e%2e/b',
  ]) {
    assert.equal(
      load(healthPath).systems.size,
      0,
      `expected healthPath=${JSON.stringify(healthPath)} to be rejected`,
    );
  }
});

test('rejects baseUrl with a query string or fragment', () => {
  for (const baseUrl of ['https://h/api?token=secret', 'https://h/api#frag']) {
    const { systems, errors } = loadRegistry({
      readFile: registryFrom(validSystem({ baseUrl })),
    });
    assert.equal(systems.size, 0, `expected ${baseUrl} to be rejected`);
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /query string or fragment/i);
  }
});

test('accepts explicitly disabled pagination params and preserves null/false', () => {
  const { systems, errors } = loadRegistry({
    readFile: registryFrom(
      validSystem({
        resources: {
          a: { path: '/a', limitParam: null, cursorParam: false },
          b: { path: '/b', limitParam: 'per_page', cursorParam: 'page' },
        },
      }),
    ),
  });

  assert.deepEqual(errors, []);
  const resource = systems.get('x1').resources.a;
  assert.equal(resource.limitParam, null);
  assert.equal(resource.cursorParam, false);
  assert.equal(systems.get('x1').resources.b.limitParam, 'per_page');
  assert.equal(systems.get('x1').resources.b.cursorParam, 'page');
});

test('rejects non-string pagination params instead of silently accepting them', () => {
  for (const [field, value] of [
    ['limitParam', 123],
    ['cursorParam', true],
    ['limitParam', {}],
  ]) {
    const registry = loadRegistry({
      readFile: registryFrom(validSystem({ resources: { a: { path: '/a', [field]: value } } })),
    });

    assert.equal(
      registry.systems.size,
      0,
      `expected ${field}=${JSON.stringify(value)} to be rejected`,
    );
    assert.equal(registry.errors[0].id, 'x1');
    assert.match(registry.errors[0].message, new RegExp(field));
    assert.throws(
      () => resolveSystem(registry, 'x1'),
      (error) => error.code === 'SYSTEM_INVALID' && error.exitCode === 2,
    );
  }
});

test('rejects percent-encoded resource paths and points at placeholders', () => {
  for (const path of ['/a%20b', '/a%2Fb']) {
    const registry = loadRegistry({
      readFile: registryFrom(validSystem({ resources: { a: { path } } })),
    });

    assert.equal(registry.systems.size, 0, `expected path ${JSON.stringify(path)} to be rejected`);
    assert.equal(registry.errors[0].id, 'x1');
    assert.match(registry.errors[0].message, /placeholders instead of percent-encoding/);
  }

  // The same rule applies to every path field, including healthPath.
  const health = loadRegistry({
    readFile: registryFrom(validSystem({ healthPath: '/health%2Fready' })),
  });
  assert.equal(health.systems.size, 0);
  assert.match(health.errors[0].message, /placeholders instead of percent-encoding/);
});

test('rejects unsupported auth schemes and headers at load time', () => {
  for (const [field, value] of [
    ['header', 'X-Api-Key'],
    ['scheme', 'Digest'],
    ['header', ''],
  ]) {
    const registry = loadRegistry({
      readFile: registryFrom(validSystem({ auth: { type: 'auto', [field]: value } })),
    });

    assert.equal(
      registry.systems.size,
      0,
      `expected auth.${field}=${JSON.stringify(value)} to be rejected`,
    );
    assert.equal(registry.errors[0].id, 'x1');
    assert.match(registry.errors[0].message, new RegExp(`auth\\.${field}`));
    assert.throws(
      () => resolveSystem(registry, 'x1'),
      (error) => error.code === 'SYSTEM_INVALID' && error.exitCode === 2,
    );
  }
});

test('accepts case-insensitive auth schemes and headers while preserving the original value', () => {
  for (const [field, value] of [
    ['header', 'private-token'],
    ['scheme', 'PRIVATE-TOKEN'],
    ['header', 'Bearer'],
    ['scheme', 'Basic'],
    ['header', 'Cookie'],
    ['scheme', 'cookie'],
  ]) {
    const { systems, errors } = loadRegistry({
      readFile: registryFrom(validSystem({ auth: { type: 'auto', [field]: value } })),
    });

    assert.deepEqual(errors, []);
    assert.equal(systems.get('x1').auth[field], value);
  }
});

test('oidc accepts Bearer or an omitted scheme', () => {
  for (const scheme of [undefined, 'Bearer', 'bearer']) {
    const { systems, errors } = loadRegistry({
      readFile: registryFrom(
        validSystem({
          auth: { type: 'oidc', scheme, oidc: { clientId: 'c', issuer: 'https://idp.example' } },
        }),
      ),
    });
    assert.deepEqual(errors, []);
    assert.equal(systems.size, 1);
  }
});

test('accepts login auth with a command, args, and timeout', () => {
  const { systems, errors } = loadRegistry({
    readFile: registryFrom(
      validSystem({
        auth: {
          type: 'login',
          login: { command: 'corp-sso', args: ['--system', 'cmdb'], timeoutMs: 60000 },
          scheme: 'PRIVATE-TOKEN',
        },
      }),
    ),
  });

  assert.deepEqual(errors, []);
  const auth = systems.get('x1').auth;
  assert.equal(auth.type, 'login');
  assert.equal(auth.login.command, 'corp-sso');
  assert.deepEqual(auth.login.args, ['--system', 'cmdb']);
  assert.equal(auth.login.timeoutMs, 60000);
  assert.equal(auth.scheme, 'PRIVATE-TOKEN');
});

test('accepts renewOnUnauthorized only as a boolean on login auth', () => {
  const accepted = loadRegistry({
    readFile: registryFrom(
      validSystem({
        auth: {
          type: 'login',
          login: { command: 'corp-sso', renewOnUnauthorized: true },
        },
      }),
    ),
  });
  assert.deepEqual(accepted.errors, []);
  assert.equal(accepted.systems.get('x1').auth.login.renewOnUnauthorized, true);

  const rejected = loadRegistry({
    readFile: registryFrom(
      validSystem({
        auth: {
          type: 'login',
          login: { command: 'corp-sso', renewOnUnauthorized: 'yes' },
        },
      }),
    ),
  });
  assert.equal(rejected.systems.size, 0);
  assert.match(rejected.errors[0].message, /renewOnUnauthorized/);
});

test('accepts oidc auth with an issuer or explicit endpoints', () => {
  const blocks = [
    { clientId: 'c', issuer: 'https://idp.example' },
    { clientId: 'c', issuer: 'https://idp.example', scopes: 'openid profile', audience: 'cmdb' },
    { clientId: 'c', issuer: 'https://idp.example', scopes: ['openid', 'profile'] },
    {
      clientId: 'c',
      deviceAuthorizationEndpoint: 'https://idp.example/device',
      tokenEndpoint: 'https://idp.example/token',
    },
  ];

  for (const oidc of blocks) {
    const { systems, errors } = loadRegistry({
      readFile: registryFrom(validSystem({ auth: { type: 'oidc', oidc } })),
    });
    assert.deepEqual(errors, [], `expected ${JSON.stringify(oidc)} to be accepted`);
    assert.equal(systems.get('x1').auth.oidc.clientId, 'c');
  }
});

test('rejects incomplete or malformed login and oidc auth blocks', () => {
  const cases = [
    { auth: { type: 'login' }, pattern: /auth\.login/ },
    { auth: { type: 'login', login: {} }, pattern: /auth\.login\.command/ },
    { auth: { type: 'login', login: { command: '' } }, pattern: /auth\.login\.command/ },
    { auth: { type: 'login', login: { command: 'x', args: 'nope' } }, pattern: /auth\.login\.args/ },
    { auth: { type: 'login', login: { command: 'x', args: [1] } }, pattern: /auth\.login\.args/ },
    { auth: { type: 'login', login: { command: 'x', timeoutMs: 0 } }, pattern: /timeoutMs/ },
    { auth: { type: 'login', login: { command: 'x', timeoutMs: 1.5 } }, pattern: /timeoutMs/ },
    { auth: { type: 'oidc' }, pattern: /auth\.oidc/ },
    { auth: { type: 'oidc', oidc: {} }, pattern: /auth\.oidc\.clientId/ },
    { auth: { type: 'oidc', oidc: { clientId: '' } }, pattern: /auth\.oidc\.clientId/ },
    { auth: { type: 'oidc', oidc: { clientId: 'c' } }, pattern: /issuer|deviceAuthorizationEndpoint/ },
    {
      auth: { type: 'oidc', oidc: { clientId: 'c', deviceAuthorizationEndpoint: 'https://idp/device' } },
      pattern: /issuer|deviceAuthorizationEndpoint/,
    },
    {
      auth: { type: 'oidc', oidc: { clientId: 'c', issuer: 'https://idp', scopes: 1 } },
      pattern: /scopes/,
    },
    {
      auth: { type: 'oidc', oidc: { clientId: 'c', issuer: 'https://idp', scopes: ['a', 1] } },
      pattern: /scopes/,
    },
    {
      auth: { type: 'oidc', oidc: { clientId: 'c', issuer: 'https://idp', audience: 2 } },
      pattern: /audience/,
    },
    {
      auth: { type: 'oidc', oidc: { clientId: 'c', issuer: 'https://idp', timeoutMs: -1 } },
      pattern: /timeoutMs/,
    },
    {
      auth: { type: 'auto', login: { command: 'x' } },
      pattern: /auth\.login is only valid/,
    },
    {
      auth: { type: 'exec', command: 'x', oidc: { clientId: 'c', issuer: 'https://idp' } },
      pattern: /auth\.oidc is only valid/,
    },
  ];

  for (const { auth, pattern } of cases) {
    const registry = loadRegistry({ readFile: registryFrom(validSystem({ auth })) });
    assert.equal(registry.systems.size, 0, `expected ${JSON.stringify(auth)} to be rejected`);
    assert.equal(registry.errors.length, 1);
    assert.match(registry.errors[0].message, pattern);
  }
});

test('oidc rejects non-Bearer schemes', () => {
  for (const scheme of ['Cookie', 'Basic', 'PRIVATE-TOKEN']) {
    const registry = loadRegistry({
      readFile: registryFrom(
        validSystem({
          auth: { type: 'oidc', scheme, oidc: { clientId: 'c', issuer: 'https://idp.example' } },
        }),
      ),
    });
    assert.equal(registry.systems.size, 0, `expected scheme ${scheme} to be rejected`);
    assert.match(registry.errors[0].message, /Bearer/);
  }
});

test('bundled template matches the documented template byte for byte', () => {
  const bundled = readFileSync(new URL('../templates/registry.example.json', import.meta.url), 'utf8');
  const documented = readFileSync(
    new URL('../../../docs/intranet-migration/templates/corpctl.registry.example.json', import.meta.url),
    'utf8',
  );

  assert.equal(bundled, documented);
});

test('bundled template defines cmdb and gitlab http systems without credentials', () => {
  const raw = readFileSync(new URL('../templates/registry.example.json', import.meta.url), 'utf8');
  const { systems, errors } = loadRegistry({ readFile: () => raw });

  assert.deepEqual(errors, []);
  assert.equal(systems.size, 2);
  assert.ok(systems.has('cmdb'));
  assert.ok(systems.has('gitlab'));

  for (const system of systems.values()) {
    assert.equal(system.mode, 'http');
    assert.deepEqual(system.auth, { type: 'auto' });
    assert.equal(typeof system.owner, 'string');
    assert.equal(typeof system.skill, 'string');
    assert.equal(typeof system.status, 'string');
    for (const [name, resource] of Object.entries(system.resources)) {
      for (const field of [
        'path',
        'itemPath',
        'searchPath',
        'itemsField',
        'limitParam',
        'cursorParam',
        'scope',
      ]) {
        assert.equal(
          typeof resource[field],
          'string',
          `${system.id}.${name}.${field} must be a string`,
        );
      }
      assert.equal(typeof resource.readOnly, 'boolean', `${system.id}.${name}.readOnly`);
    }
  }

  assert.doesNotMatch(raw, /token|secret|credential|authorization|password/i);
});

test('oidc issuer and endpoints follow the same URL policy as baseUrl', () => {
  const load = (auth, extra = {}) =>
    loadRegistry({ readFile: registryFrom(validSystem({ auth, ...extra })) });
  const oidc = (block) => ({ type: 'oidc', oidc: { clientId: 'c', ...block } });

  // Plain HTTP needs allowInsecure, exactly like baseUrl.
  assert.equal(load(oidc({ issuer: 'http://idp.internal' })).systems.size, 0);
  assert.equal(
    load(oidc({ issuer: 'http://idp.internal' }), { allowInsecure: true }).systems.size,
    1,
  );

  // Loopback and link-local need allowLoopback.
  for (const issuer of ['https://127.0.0.1', 'https://localhost', 'https://169.254.1.1']) {
    assert.equal(load(oidc({ issuer })).systems.size, 0, issuer);
    assert.equal(load(oidc({ issuer }), { allowLoopback: true }).systems.size, 1, issuer);
  }

  // Not a URL, or a URL carrying credentials/query/fragment, fails at load.
  for (const issuer of [
    'not a url',
    'https://user:pw@idp.example',
    'https://idp.example/?x=1',
    'https://idp.example/#frag',
  ]) {
    assert.equal(load(oidc({ issuer })).systems.size, 0, issuer);
  }

  // Explicitly configured endpoints are validated too.
  assert.equal(
    load(
      oidc({
        deviceAuthorizationEndpoint: 'http://idp.internal/device',
        tokenEndpoint: 'http://idp.internal/token',
      }),
    ).systems.size,
    0,
  );

  // Static credential fields are rejected rather than silently ignored.
  for (const auth of [
    { type: 'oidc', env: 'TOKEN', oidc: { clientId: 'c', issuer: 'https://idp.example' } },
    { type: 'oidc', command: 'get-token', oidc: { clientId: 'c', issuer: 'https://idp.example' } },
    { type: 'login', command: 'get-token', login: { command: 'get-token' } },
    { type: 'login', env: 'TOKEN', login: { command: 'get-token' } },
  ]) {
    const registry = load(auth);
    assert.equal(registry.systems.size, 0, JSON.stringify(auth));
    assert.match(registry.errors[0].message, /auth\.(env|command|args) is not valid/);
  }
});

test('bundled sso template defines an oidc and a login system without credentials', () => {
  const raw = readFileSync(
    new URL('../templates/registry.sso.example.json', import.meta.url),
    'utf8',
  );
  const { systems, errors } = loadRegistry({ readFile: () => raw });

  assert.deepEqual(errors, []);
  assert.equal(systems.size, 2);
  assert.equal(systems.get('cmdb-sso').auth.type, 'oidc');
  assert.equal(systems.get('cmdb-sso').auth.oidc.clientId, 'corpctl-cli');
  assert.equal(systems.get('wiki').auth.type, 'login');
  assert.equal(systems.get('wiki').auth.scheme, 'Cookie');
  assert.equal(systems.get('wiki').auth.login.timeoutMs, 120000);

  for (const system of systems.values()) {
    assert.equal(system.status, 'example');
    for (const resource of Object.values(system.resources)) {
      assert.equal(resource.readOnly, true);
    }
  }

  assert.doesNotMatch(raw, /token|secret|credential|authorization|password/i);
});

test('documented sso template matches the bundled one byte for byte', () => {
  const bundled = readFileSync(
    new URL('../templates/registry.sso.example.json', import.meta.url),
    'utf8',
  );
  const documented = readFileSync(
    new URL('../../../docs/intranet-migration/templates/corpctl.registry.sso.example.json', import.meta.url),
    'utf8',
  );

  assert.equal(bundled, documented);
});

test('bundled gitlab cookie template loads and matches the documented copy', () => {
  const raw = readFileSync(
    new URL('../templates/registry.gitlab-cookie.example.json', import.meta.url),
    'utf8',
  );
  const { systems, errors } = loadRegistry({ readFile: () => raw });

  assert.deepEqual(errors, []);
  assert.equal(systems.size, 1);
  const gitlab = systems.get('gitlab');
  assert.equal(gitlab.auth.type, 'login');
  assert.equal(gitlab.auth.scheme, 'Cookie');
  assert.equal(gitlab.auth.login.command, 'node');
  assert.match(gitlab.auth.login.args[0], /gitlab-cookie-login\.mjs$/);
  assert.equal(gitlab.healthPath, '/user');
  for (const resource of Object.values(gitlab.resources)) {
    assert.equal(resource.readOnly, true);
  }
  // "password" is part of the system label; no credential value may appear.
  assert.doesNotMatch(raw, /token|secret|credential|authorization/i);

  const documented = readFileSync(
    new URL('../../../docs/intranet-migration/templates/corpctl.registry.gitlab-cookie.example.json', import.meta.url),
    'utf8',
  );
  assert.equal(documented, raw);
});

test('the documented GitLab login example matches the packaged script', () => {
  const bundled = readFileSync(
    new URL('../examples/gitlab-cookie-login.mjs', import.meta.url),
    'utf8',
  );
  const documented = readFileSync(
    new URL('../../../docs/intranet-migration/examples/gitlab-cookie-login.mjs', import.meta.url),
    'utf8',
  );

  assert.equal(bundled, documented);
});
