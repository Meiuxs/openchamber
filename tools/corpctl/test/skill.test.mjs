import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

function read(relativePath) {
  return readFileSync(resolve(repoRoot, relativePath), 'utf8');
}

function parseFrontmatter(markdown) {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  assert.ok(match, 'expected YAML frontmatter at the top of the skill');
  const fields = {};
  for (const line of match[1].split(/\r?\n/)) {
    const field = line.match(/^([A-Za-z][\w-]*):\s*(.+)$/);
    if (field) {
      fields[field[1]] = field[2].trim();
    }
  }
  return fields;
}

const SKILLS = {
  'intranet-system-access': {
    file: '.agents/skills/intranet-system-access/SKILL.md',
    headings: [
      'When to use',
      'Command contract',
      'Register a system',
      'CLI or MCP',
      'Exit codes',
      'Safety',
    ],
  },
  'corp-index': {
    file: '.agents/skills/corp-index/SKILL.md',
    headings: ['When to use', 'Indexed systems', 'Discovering capabilities', 'Maintenance'],
  },
};

for (const [name, { file, headings }] of Object.entries(SKILLS)) {
  test(`${name} declares name/description frontmatter and the required headings`, () => {
    const markdown = read(file);
    const frontmatter = parseFrontmatter(markdown);

    assert.equal(frontmatter.name, name);
    assert.ok(
      typeof frontmatter.description === 'string' && frontmatter.description.length >= 20,
      'description must be a meaningful single line',
    );

    assert.match(markdown, /^# .+$/m, 'expected a top-level title');
    for (const heading of headings) {
      assert.match(
        markdown,
        new RegExp(`^##\\s+${heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'm'),
        `missing required heading: ${heading}`,
      );
    }
  });
}

test('intranet-system-access covers the full CLI surface', () => {
  const markdown = read(SKILLS['intranet-system-access'].file);

  const commands = [
    'corpctl health',
    'corpctl init',
    'corpctl auth set <system>',
    'corpctl auth status <system>',
    'corpctl auth delete <system>',
    'corpctl <system> health',
    'corpctl <system> describe',
    'corpctl <system> <resource> list',
    'corpctl <system> <resource> get',
    'corpctl <system> <resource> search',
    'corpctl <system> <resource> create',
    'corpctl <system> <resource> update',
    'corpctl <system> <resource> delete',
  ];
  for (const command of commands) {
    assert.ok(markdown.includes(command), `missing command example: ${command}`);
  }

  const options = [
    '--limit',
    '--cursor',
    '--fields',
    '--dry-run',
    '--confirm',
    '--data',
    '--idempotency-key',
  ];
  for (const option of options) {
    assert.ok(markdown.includes(option), `missing option: ${option}`);
  }
});

test('intranet-system-access documents exit codes 0 through 6', () => {
  const markdown = read(SKILLS['intranet-system-access'].file);

  for (let code = 0; code <= 6; code += 1) {
    assert.match(markdown, new RegExp(`\\b${code}\\b`), `missing exit code ${code}`);
  }
  assert.match(markdown, /Exit codes/i);
});

test('intranet-system-access explains credential and write safety', () => {
  const markdown = read(SKILLS['intranet-system-access'].file);

  assert.match(markdown, /--confirm/i);
  assert.match(markdown, /credential store|keychain|DPAPI|Secret Service/i);
  assert.match(markdown, /audit/i);
  assert.match(markdown, /never (print|log|echo)|do not (print|log|echo)/i);
});

test('intranet-system-access minimally costs MCP context by defaulting to the CLI', () => {
  const markdown = read(SKILLS['intranet-system-access'].file);

  assert.match(markdown, /context (cost|budget|window)/i);
  assert.match(markdown, /default to the CLI|CLI by default/i);
  assert.match(markdown, /MCP/i);
});

test('registry contract reference documents every field and a complete example', () => {
  const reference = read(
    '.agents/skills/intranet-system-access/references/registry-contract.md',
  );

  const fields = [
    'baseUrl',
    'resources',
    'itemPath',
    'searchPath',
    'itemsField',
    'limitParam',
    'cursorParam',
    'allowInsecure',
    'allowLoopback',
    'scope',
    'readOnly',
    'auth',
  ];
  for (const field of fields) {
    assert.ok(reference.includes(field), `missing registry field: ${field}`);
  }

  const blocks = [...reference.matchAll(/```json\r?\n([\s\S]*?)```/g)]
    .map((match) => JSON.parse(match[1]))
    .filter((block) => Array.isArray(block.systems) && block.systems.length > 0);
  assert.ok(blocks.length >= 1, 'expected a complete registry example');

  const registry = blocks[0];
  assert.equal(registry.version, 1);
  const [system] = registry.systems;
  assert.ok(system.baseUrl, 'example must include baseUrl');
  assert.ok(system.auth, 'example must include auth');
  assert.equal(typeof system.allowInsecure, 'boolean');
  assert.equal(typeof system.allowLoopback, 'boolean');

  const [resource] = Object.values(system.resources);
  for (const field of [
    'itemPath',
    'searchPath',
    'itemsField',
    'limitParam',
    'cursorParam',
    'scope',
    'readOnly',
  ]) {
    assert.ok(field in resource, `example resource must include ${field}`);
  }
});

test('skill bodies never embed credentials, tokens, or internal hosts', () => {
  const files = [
    SKILLS['intranet-system-access'].file,
    '.agents/skills/intranet-system-access/references/registry-contract.md',
    SKILLS['corp-index'].file,
  ];

  for (const file of files) {
    const markdown = read(file);

    assert.doesNotMatch(
      markdown,
      /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/,
      `${file} must not contain a concrete bearer token`,
    );
    assert.doesNotMatch(
      markdown,
      /\btoken\s*=\s*[^\s`'"<>]+/i,
      `${file} must not contain an inline token assignment`,
    );
    assert.doesNotMatch(
      markdown,
      /corp\.internal|\.corp\.local|\.intra\./i,
      `${file} must use placeholder example hosts`,
    );
  }

  assert.match(
    read('.agents/skills/intranet-system-access/references/registry-contract.md'),
    /cmdb\.corp\.example/,
    'examples must use the documented placeholder host',
  );
});

test('corp-index only indexes systems and defers system usage to the system skill', () => {
  const markdown = read(SKILLS['corp-index'].file);

  assert.match(markdown, /System[^\n]*Skill/i, 'expected a system-to-skill mapping');
  assert.ok(markdown.includes('corpctl <system> describe'));
  assert.ok(markdown.includes('corpctl <system> health'));
  assert.match(markdown, /do not (copy|duplicate)|must not (copy|duplicate)/i);
});
