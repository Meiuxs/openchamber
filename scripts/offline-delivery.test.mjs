import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';

import {
  DELIVERED_DOCS,
  DELIVERED_SKILLS,
  deliveryTarballs,
  verifyStaging,
} from './lib/offline-delivery.mjs';

const VERSION = '2.11.0';
const CORPCTL_MEMBERS = [
  'package/package.json',
  'package/bin/corpctl.mjs',
  'package/src/cli.mjs',
  'package/templates/registry.example.json',
  'package/templates/registry.sso.example.json',
  'package/templates/registry.gitlab-cookie.example.json',
  'package/examples/gitlab-cookie-login.mjs',
];

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function makeStaging({ version = VERSION } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-offline-delivery-'));
  roots.push(dir);

  for (const name of deliveryTarballs(version)) {
    fs.writeFileSync(path.join(dir, name), '');
  }
  for (const name of ['install.ps1', 'install.sh', 'INSTALL.txt', 'registry.example.json']) {
    fs.writeFileSync(path.join(dir, name), '');
  }

  fs.mkdirSync(path.join(dir, 'skills'));
  fs.writeFileSync(
    path.join(dir, 'skills', 'manifest.json'),
    JSON.stringify({ skills: DELIVERED_SKILLS }, null, 2),
  );
  for (const skill of DELIVERED_SKILLS) {
    fs.mkdirSync(path.join(dir, 'skills', skill));
    fs.writeFileSync(path.join(dir, 'skills', skill, 'SKILL.md'), `# ${skill}\n`);
  }

  fs.mkdirSync(path.join(dir, 'commands'));
  fs.writeFileSync(
    path.join(dir, 'commands', 'manifest.json'),
    JSON.stringify({ commands: ['gitlab-issue-auto.md'] }, null, 2),
  );
  fs.writeFileSync(path.join(dir, 'commands', 'gitlab-issue-auto.md'), '# command\n');

  for (const doc of DELIVERED_DOCS) {
    const target = path.join(dir, 'docs', 'intranet-migration', doc);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `# ${path.basename(doc)}\n`);
  }

  return dir;
}

function fakeTar({ version = VERSION, entries = CORPCTL_MEMBERS, manifestVersion = version } = {}) {
  return (file, args) => {
    assert.equal(file, 'tar');
    if (args[0] === '-tzf') return `${entries.join('\n')}\n`;
    if (args[0] === '-xOf' && args[2] === 'package/package.json') {
      return JSON.stringify({ name: '@openchamber/corpctl', version: manifestVersion });
    }
    throw new Error(`unexpected tar invocation: ${args.join(' ')}`);
  };
}

test('delivery tarball names and delivered skills are fixed', () => {
  assert.deepEqual(deliveryTarballs(VERSION), [
    `openchamber-sdk-${VERSION}.tgz`,
    `openchamber-web-${VERSION}.tgz`,
    `openchamber-corpctl-${VERSION}.tgz`,
  ]);
  assert.deepEqual(DELIVERED_SKILLS, [
    'gitlab-issue-create',
    'intranet-system-access',
    'corp-index',
    'oil-diff',
  ]);
  // The integrator guide and the per-auth guides travel with the package.
  assert.ok(DELIVERED_DOCS.includes('内网系统接入-接入者指南.md'));
  assert.ok(DELIVERED_DOCS.includes('内网系统接入-Cookie认证接入说明.md'));
  assert.ok(DELIVERED_DOCS.includes('内网系统接入-SSO认证扩展说明.md'));
  assert.ok(DELIVERED_DOCS.includes('内网系统接入-GitLab用户名密码登录案例.md'));
  assert.ok(DELIVERED_DOCS.includes('examples/gitlab-cookie-login.mjs'));
  assert.ok(DELIVERED_DOCS.includes('templates/corpctl.registry.gitlab-cookie.example.json'));
  assert.ok(DELIVERED_DOCS.includes('templates/corpctl.registry.sso.example.json'));
  assert.ok(DELIVERED_DOCS.includes('templates/skill.example.md'));
});

test('an empty staging directory reports every missing artifact', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-offline-delivery-empty-'));
  roots.push(dir);

  const { ok, errors } = verifyStaging(dir, VERSION, {});
  assert.equal(ok, false);
  for (const name of deliveryTarballs(VERSION)) {
    assert.ok(errors.some((error) => error.includes(name)), `missing tarball error for ${name}`);
  }
  for (const name of ['install.ps1', 'install.sh', 'INSTALL.txt', 'registry.example.json']) {
    assert.ok(errors.some((error) => error.includes(name)), `missing file error for ${name}`);
  }
  assert.ok(errors.some((error) => error.includes('skills/manifest.json')));
  assert.ok(errors.some((error) => error.includes('commands/manifest.json')));
  for (const doc of DELIVERED_DOCS) {
    assert.ok(
      errors.some((error) => error.includes(path.join('docs', 'intranet-migration', doc))),
      `missing doc error for ${doc}`,
    );
  }
});

test('a complete staging directory passes verification', () => {
  const dir = makeStaging();
  const { ok, errors } = verifyStaging(dir, VERSION, { execFileSync: fakeTar() });
  assert.deepEqual(errors, []);
  assert.equal(ok, true);
});

test('a corpctl tarball without bin/corpctl.mjs or src/cli.mjs fails', () => {
  const dir = makeStaging();
  const entries = CORPCTL_MEMBERS.filter(
    (member) => member !== 'package/bin/corpctl.mjs' && member !== 'package/src/cli.mjs',
  );
  const { ok, errors } = verifyStaging(dir, VERSION, {
    execFileSync: fakeTar({ entries }),
  });
  assert.equal(ok, false);
  assert.ok(errors.some((error) => error.includes('package/bin/corpctl.mjs')));
  assert.ok(errors.some((error) => error.includes('package/src/cli.mjs')));
});

test('a corpctl tarball without the registry example template fails', () => {
  const dir = makeStaging();
  const entries = CORPCTL_MEMBERS.filter(
    (member) => member !== 'package/templates/registry.example.json',
  );
  const { ok, errors } = verifyStaging(dir, VERSION, {
    execFileSync: fakeTar({ entries }),
  });
  assert.equal(ok, false);
  assert.ok(errors.some((error) => error.includes('package/templates/registry.example.json')));
});

test('a corpctl tarball without the SSO registry template fails', () => {
  const dir = makeStaging();
  const entries = CORPCTL_MEMBERS.filter(
    (member) => member !== 'package/templates/registry.sso.example.json',
  );
  const { ok, errors } = verifyStaging(dir, VERSION, {
    execFileSync: fakeTar({ entries }),
  });
  assert.equal(ok, false);
  assert.ok(errors.some((error) => error.includes('package/templates/registry.sso.example.json')));
});

test('a 0-byte or corrupt tarball with an empty listing fails', () => {
  const dir = makeStaging();
  const { ok, errors } = verifyStaging(dir, VERSION, {
    execFileSync: fakeTar({ entries: [] }),
  });
  assert.equal(ok, false);
  for (const name of deliveryTarballs(VERSION)) {
    assert.ok(
      errors.some((error) => error.includes(name) && error.includes('package/package.json')),
      `expected ${name} to be rejected for lacking package/package.json`,
    );
  }
});

test('an sdk or web tarball without package/package.json fails', () => {
  const dir = makeStaging();
  const entries = CORPCTL_MEMBERS.filter((member) => member !== 'package/package.json');
  const { ok, errors } = verifyStaging(dir, VERSION, {
    execFileSync: fakeTar({ entries }),
  });
  assert.equal(ok, false);
  for (const name of deliveryTarballs(VERSION).slice(0, 2)) {
    assert.ok(errors.some((error) => error.includes(name) && error.includes('package/package.json')));
  }
});

test('a tarball that tar cannot read fails instead of passing the existence check', () => {
  const dir = makeStaging();
  const exec = (file, args) => {
    assert.equal(file, 'tar');
    if (args[0] === '-tzf' && args[1].startsWith('openchamber-sdk-')) {
      throw new Error('gzip: not in gzip format');
    }
    return fakeTar()(file, args);
  };
  const { ok, errors } = verifyStaging(dir, VERSION, { execFileSync: exec });
  assert.equal(ok, false);
  assert.ok(
    errors.some((error) => error.includes('cannot list openchamber-sdk-') && error.includes('gzip')),
  );
});

test('a corpctl tarball with a mismatched package version fails', () => {
  const dir = makeStaging();
  const { ok, errors } = verifyStaging(dir, VERSION, {
    execFileSync: fakeTar({ manifestVersion: '2.10.0' }),
  });
  assert.equal(ok, false);
  assert.ok(errors.some((error) => error.includes('2.10.0') && error.includes(VERSION)));
});

test('a skills manifest missing a delivered skill fails', () => {
  const dir = makeStaging();
  fs.writeFileSync(
    path.join(dir, 'skills', 'manifest.json'),
    JSON.stringify({ skills: DELIVERED_SKILLS.filter((name) => name !== 'corp-index') }),
  );
  const { ok, errors } = verifyStaging(dir, VERSION, { execFileSync: fakeTar() });
  assert.equal(ok, false);
  assert.ok(errors.some((error) => error.includes('corp-index')));
});

test('a missing skill directory or command file fails', () => {
  const dir = makeStaging();
  fs.rmSync(path.join(dir, 'skills', 'intranet-system-access', 'SKILL.md'));
  fs.rmSync(path.join(dir, 'commands', 'gitlab-issue-auto.md'));
  const { ok, errors } = verifyStaging(dir, VERSION, { execFileSync: fakeTar() });
  assert.equal(ok, false);
  assert.ok(errors.some((error) => error.includes('intranet-system-access')));
  assert.ok(errors.some((error) => error.includes('gitlab-issue-auto.md')));
});

test('a missing or empty integration document fails', () => {
  const dir = makeStaging();
  fs.rmSync(path.join(dir, 'docs', 'intranet-migration', '内网系统接入-SSO认证扩展说明.md'));
  fs.writeFileSync(
    path.join(dir, 'docs', 'intranet-migration', '内网系统接入-Cookie认证接入说明.md'),
    '  \n',
  );

  const { ok, errors } = verifyStaging(dir, VERSION, { execFileSync: fakeTar() });
  assert.equal(ok, false);
  assert.ok(errors.some((error) => error.includes('内网系统接入-SSO认证扩展说明.md')));
  assert.ok(errors.some((error) => error.includes('empty doc') && error.includes('Cookie')));
});
