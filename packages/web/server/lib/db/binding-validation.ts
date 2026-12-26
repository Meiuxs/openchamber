import { connectionSslIssueOf } from './ssl.js';
import type { DbEngine, DbSslMode } from './types.js';

export interface ValidationSsh {
  host: string;
  port: number;
  user: string;
  auth: string;
  keyPath?: string | undefined;
  proxyJump?: string | undefined;
  hostKeyFingerprint?: string | undefined;
}

export interface ValidationIssue {
  message: string;
  path: (string | number)[];
}

export interface BindingValidationInput {
  engine: DbEngine;
  host: string;
  port: string;
  username: string;
  sslMode: DbSslMode;
  sslRootCert?: string | undefined;
  sslCert?: string | undefined;
  sslKey?: string | undefined;
  ssh: ValidationSsh | null;
  secrets: {
    dsn?: string | undefined;
    sshPassword?: string | undefined;
    sshPassphrase?: string | undefined;
  };
}

export interface ValidationIssue {
  message: string;
  path: (string | number)[];
}

const portProblemOf = (value: string): string | null => {
  if (!/^\d{1,5}$/.test(value)) return 'Port must be a number';
  const port = Number(value);
  return port >= 1 && port <= 65535 ? null : 'Port must be between 1 and 65535';
};

export const connectionIssuesOf = (value: BindingValidationInput): ValidationIssue[] => {
  const issues: ValidationIssue[] = [];
  const sqlite = value.engine === 'sqlite';
  const sslIssue = connectionSslIssueOf({
    engine: value.engine,
    sslMode: value.sslMode,
    sslRootCert: value.sslRootCert,
    sslCert: value.sslCert,
    sslKey: value.sslKey,
  });
  if (sslIssue !== null) {
    const path = sslIssue.includes('SSL mode') || sslIssue === 'SQLite does not use SSL' ? ['sslMode'] : ['sslMode'];
    issues.push({ message: sslIssue, path });
  }
  if (sqlite) {
    if (value.username !== '') issues.push({ message: 'SQLite does not use a username', path: ['username'] });
    if (value.secrets.dsn !== undefined) {
      issues.push({ message: 'SQLite does not use a password', path: ['secrets', 'dsn'] });
    }
    if (value.secrets.sshPassword !== undefined || value.secrets.sshPassphrase !== undefined) {
      issues.push({ message: 'SQLite does not use SSH secrets', path: ['secrets'] });
    }
    if (value.ssh !== null) issues.push({ message: 'SQLite does not use SSH', path: ['ssh'] });
    if (value.port !== '') {
      const problem = portProblemOf(value.port);
      if (problem) issues.push({ message: problem, path: ['port'] });
    }
  } else {
    if (value.host === '') issues.push({ message: 'Host is required', path: ['host'] });
    const problem = portProblemOf(value.port);
    if (problem) issues.push({ message: problem, path: ['port'] });
  }
  return issues;
};

export const addConnectionIssues = (
  issues: ValidationIssue[],
  context: { addIssue: (issue: { code: 'custom'; message: string; path: (string | number)[] }) => void },
): void => {
  for (const issue of issues) {
    context.addIssue({ code: 'custom', message: issue.message, path: issue.path });
  }
};

