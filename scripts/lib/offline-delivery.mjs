import { execFileSync as nodeExecFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// Skills that must ship in every offline package. The install scripts read only
// the generated skills/manifest.json, so this list is the single source of truth.
export const DELIVERED_SKILLS = [
  'gitlab-issue-create',
  'intranet-system-access',
  'corp-index',
  'oil-diff',
];

// Documentation that ships inside the offline package under
// docs/intranet-migration/. These are read on the target machine, so they are
// copied verbatim; the installer does not move them into a user directory.
export const DELIVERED_DOCS = [
  'README.md',
  '内网系统接入-接入者指南.md',
  '内网系统接入技术方案-v3.md',
  '内网系统接入需求规格说明书-v3.md',
  '内网系统接入-Cookie认证接入说明.md',
  '内网系统接入-SSO认证扩展说明.md',
  '内网系统接入-GitLab用户名密码登录案例.md',
  'examples/gitlab-cookie-login.mjs',
  '内网系统接入工具审查记录.md',
  '内网系统接入工具验收报告.html',
  '内网系统接入工具执行报告.html',
  'templates/corpctl.registry.example.json',
  'templates/corpctl.registry.sso.example.json',
  'templates/corpctl.registry.gitlab-cookie.example.json',
  'templates/skill.example.md',
  'templates/corp-index.example.md',
  'templates/systems.example.json',
  'templates/policy.intranet.example.json',
  'templates/skills-index.example.json',
  'templates/opencode.project.example.json',
];

// Every delivery tarball must be a readable gzip archive that contains a
// package manifest. corpctl additionally needs its entrypoint, CLI module, and
// shipped registry template, otherwise the installed CLI cannot work.
const DEFAULT_TARBALL_MEMBERS = ['package/package.json'];

const CORPCTL_TARBALL_MEMBERS = [
  'package/bin/corpctl.mjs',
  'package/src/cli.mjs',
  'package/package.json',
  'package/templates/registry.example.json',
  'package/templates/registry.sso.example.json',
  'package/templates/registry.gitlab-cookie.example.json',
  'package/examples/gitlab-cookie-login.mjs',
];

const REQUIRED_STAGING_FILES = [
  'install.ps1',
  'install.sh',
  'INSTALL.txt',
  'registry.example.json',
];

// The three tarballs a complete offline package must contain.
export function deliveryTarballs(version) {
  return [
    `openchamber-sdk-${version}.tgz`,
    `openchamber-web-${version}.tgz`,
    `openchamber-corpctl-${version}.tgz`,
  ];
}

// Verify the assembled staging directory before it is compressed. Dependencies
// are injectable so tests never invoke the real npm/tar binaries or depend on
// build output; production callers use the filesystem and tar defaults.
export function verifyStaging(dir, version, { exists, readFile, execFileSync } = {}) {
  const fileExists = exists ?? ((file) => fs.existsSync(file));
  const readText = readFile ?? ((file) => fs.readFileSync(file, 'utf8'));
  const exec = execFileSync ?? ((file, args, options) => nodeExecFileSync(file, args, options));
  const errors = [];
  const stagingPath = (name) => path.join(dir, name);

  const requireFile = (name, label) => {
    if (fileExists(stagingPath(name))) return true;
    errors.push(`missing ${label}: ${name}`);
    return false;
  };

  const tarballs = deliveryTarballs(version);
  for (let index = 0; index < tarballs.length; index += 1) {
    const name = tarballs[index];
    if (!requireFile(name, 'tarball')) continue;

    const isCorpctl = index === tarballs.length - 1;
    const requiredMembers = isCorpctl ? CORPCTL_TARBALL_MEMBERS : DEFAULT_TARBALL_MEMBERS;
    const members = listTarball(name);
    if (!members) continue;
    for (const member of requiredMembers) {
      if (!members.includes(member)) errors.push(`missing ${member} in ${name}`);
    }
    // A 0-byte or corrupt archive fails here instead of passing the existence check.
    if (isCorpctl) verifyCorpctlManifest(name, members);
  }
  for (const name of REQUIRED_STAGING_FILES) requireFile(name, 'file');

  const skillsManifestFile = 'skills/manifest.json';
  if (requireFile(skillsManifestFile, 'manifest')) {
    const manifest = readJson(skillsManifestFile, 'skills');
    if (manifest) {
      const names = Array.isArray(manifest.skills) ? manifest.skills : [];
      for (const skill of DELIVERED_SKILLS) {
        if (!names.includes(skill)) {
          errors.push(`${skillsManifestFile} is missing delivered skill: ${skill}`);
          continue;
        }
        if (!fileExists(stagingPath(path.join('skills', skill, 'SKILL.md')))) {
          errors.push(`missing skills/${skill}/SKILL.md`);
        }
      }
    }
  }

  const commandsManifestFile = 'commands/manifest.json';
  if (requireFile(commandsManifestFile, 'manifest')) {
    const manifest = readJson(commandsManifestFile, 'commands');
    if (manifest) {
      const names = Array.isArray(manifest.commands) ? manifest.commands : [];
      for (const command of names) {
        if (!fileExists(stagingPath(path.join('commands', command)))) {
          errors.push(`missing commands/${command}`);
        }
      }
    }
  }

  // Documentation is part of the deliverable: an operator on an isolated
  // machine has no other copy of the integration guides or the registry
  // template examples.
  for (const name of DELIVERED_DOCS) {
    const relative = path.join('docs', 'intranet-migration', name);
    if (!requireFile(relative, 'doc')) continue;
    try {
      if (readText(stagingPath(relative)).trim() === '') {
        errors.push(`empty doc: ${relative}`);
      }
    } catch (error) {
      errors.push(`cannot read ${relative}: ${error.message}`);
    }
  }

  return { ok: errors.length === 0, errors };

  function readJson(name, label) {
    let text;
    try {
      text = readText(stagingPath(name));
    } catch (error) {
      errors.push(`cannot read ${name}: ${error.message}`);
      return null;
    }
    try {
      return JSON.parse(text);
    } catch (error) {
      errors.push(`invalid ${label} JSON in ${name}: ${error.message}`);
      return null;
    }
  }

  function listTarball(name) {
    let listing;
    try {
      listing = exec('tar', ['-tzf', name], { cwd: dir, encoding: 'utf8' });
    } catch (error) {
      errors.push(`cannot list ${name}: ${error.message}`);
      return null;
    }
    return String(listing)
      .split(/\r?\n/)
      .map((member) => member.trim())
      .filter(Boolean);
  }

  function verifyCorpctlManifest(name, members) {
    // The missing-member error was already recorded above; do not report twice.
    if (!members.includes('package/package.json')) return;

    let manifestText;
    try {
      manifestText = exec('tar', ['-xOf', name, 'package/package.json'], {
        cwd: dir,
        encoding: 'utf8',
      });
    } catch (error) {
      errors.push(`cannot read package/package.json in ${name}: ${error.message}`);
      return;
    }

    let manifest;
    try {
      manifest = JSON.parse(String(manifestText));
    } catch (error) {
      errors.push(`invalid package/package.json in ${name}: ${error.message}`);
      return;
    }
    if (manifest.version !== version) {
      errors.push(
        `corpctl tarball version ${manifest.version ?? 'unknown'} does not match release ${version}`,
      );
    }
  }
}
