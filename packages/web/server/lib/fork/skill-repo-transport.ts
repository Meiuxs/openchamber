import { allowedInsecureGitOrigins } from '../enterprise-mode.js';
import type { EnterprisePolicyOptions } from '../enterprise-mode.js';

export type SkillRepoSourceOptions = {
  policy?: EnterprisePolicyOptions;
};

export type SkillRepoHttpParts = {
  host: string;
  port: string;
  pathSegments: string[];
};

export type SkillRepoSshParts = {
  host: string;
  port: string;
};

export type SkillRepoTransport =
  | { ok: false; error: { kind: 'invalidSource'; message: string } }
  | {
    ok: true;
    urlFormat: 'https' | 'ssh' | 'shorthand';
    scheme: 'http' | 'https';
    urlParts: SkillRepoHttpParts | null;
    sshParts: SkillRepoSshParts | null;
    gitHost: string;
  };

const isAllowedPlainHttpOrigin = (raw: string, options: SkillRepoSourceOptions) => {
  try {
    return allowedInsecureGitOrigins(options.policy).has(new URL(raw).origin);
  } catch {
    return false;
  }
};

const readHttpSource = (raw: string): SkillRepoHttpParts | null => {
  try {
    const url = new URL(raw);
    if (url.username || url.password) return null;
    return {
      host: url.hostname.toLowerCase(),
      port: url.port,
      pathSegments: url.pathname.split('/').filter(Boolean),
    };
  } catch {
    return null;
  }
};

const readSshSource = (raw: string): SkillRepoSshParts | null => {
  const withoutUser = raw.split('@')[1];
  if (!withoutUser) return null;
  const hostPart = withoutUser.split(':')[0];
  const portPart = withoutUser.split(':')[1] ?? '';
  const port = portPart.match(/^\d+/)?.[0] ?? '';
  return hostPart ? { host: hostPart.toLowerCase(), port } : null;
};

export const readSkillRepoTransport = (raw: string, options: SkillRepoSourceOptions): SkillRepoTransport => {
  const isPlainHttp = raw.slice(0, 7).toLowerCase() === 'http://';
  if (isPlainHttp && !isAllowedPlainHttpOrigin(raw, options)) {
    return { ok: false, error: { kind: 'invalidSource', message: 'Plain HTTP sources must be listed in allowedInsecureGitOrigins' } };
  }

  const urlFormat = raw.startsWith('https://') || isPlainHttp ? 'https' : raw.startsWith('git@') ? 'ssh' : 'shorthand';
  const scheme = isPlainHttp ? 'http' : 'https';
  const urlParts = urlFormat === 'https' ? readHttpSource(raw) : null;
  const sshParts = urlFormat === 'ssh' ? readSshSource(raw) : null;
  const gitHost = urlParts ? urlParts.host : sshParts ? sshParts.host : '';

  if (!gitHost && urlFormat !== 'shorthand') {
    return { ok: false, error: { kind: 'invalidSource', message: 'Invalid repository URL format' } };
  }

  return { ok: true, urlFormat, scheme, urlParts, sshParts, gitHost };
};

type SkillRepoCloneUrls = { ssh: string; https: string };

export const buildSkillRepoCloneUrls = ({ scheme, gitHost, urlParts, sshParts, owner, repo }: {
  scheme: 'http' | 'https';
  gitHost: string;
  urlParts: SkillRepoHttpParts | null;
  sshParts: SkillRepoSshParts | null;
  owner: string;
  repo: string;
}): SkillRepoCloneUrls => {
  const sourcePort = urlParts ? urlParts.port : sshParts ? sshParts.port : '';
  const ssh = sourcePort
    ? `ssh://git@${gitHost}:${sourcePort}/${owner}/${repo}.git`
    : `git@${gitHost}:${owner}/${repo}.git`;
  const https = `${scheme}://${sourcePort ? `${gitHost}:${sourcePort}` : gitHost}/${owner}/${repo}.git`;
  return { ssh, https };
};
