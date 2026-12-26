import { existsSync } from 'node:fs';

export const WINDOWS_SSH_AGENT_PIPE = '\\\\.\\pipe\\openssh-ssh-agent';

export const resolveSshAgentSocket = (
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (candidate: string) => boolean = existsSync,
): string | null => {
  const configured = (env.SSH_AUTH_SOCK ?? '').trim();
  if (configured !== '' && (platform === 'win32' || exists(configured))) return configured;
  if (platform === 'win32' && exists(WINDOWS_SSH_AGENT_PIPE)) return WINDOWS_SSH_AGENT_PIPE;
  return null;
};
