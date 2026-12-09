import { describe, expect, it } from 'vitest';
import { normalizeGitLabInstance } from './instance.js';
import { isInsecureHttpOrigin, normalizeOriginInstance } from '../source-control/origin-instance.js';

describe('normalizeGitLabInstance', () => {
  it('normalizes GitLab.com and self-managed origins', () => {
    expect(normalizeGitLabInstance('gitlab.com')).toBe('https://gitlab.com');
    expect(normalizeGitLabInstance('https://GitLab.Example.com:8443/')).toBe('https://gitlab.example.com:8443');
    expect(normalizeGitLabInstance('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080');
    expect(normalizeGitLabInstance('http://10.0.0.5')).toBe('http://10.0.0.5');
    expect(normalizeGitLabInstance('http://192.168.1.10:8080/')).toBe('http://192.168.1.10:8080');
    expect(normalizeGitLabInstance('http://172.16.0.2')).toBe('http://172.16.0.2');
    expect(normalizeGitLabInstance('http://169.254.10.20')).toBe('http://169.254.10.20');
    expect(normalizeGitLabInstance('http://[fd12:3456::1]:8080')).toBe('http://[fd12:3456::1]:8080');
    expect(normalizeGitLabInstance('http://[fe80::1]')).toBe('http://[fe80::1]');
    expect(normalizeGitLabInstance('http://gitlab')).toBe('http://gitlab');
    expect(normalizeGitLabInstance('http://GitLab.Lan')).toBe('http://gitlab.lan');
    expect(normalizeGitLabInstance('http://git.corp.internal')).toBe('http://git.corp.internal');
    expect(normalizeGitLabInstance('http://nas.local:3000')).toBe('http://nas.local:3000');
  });

  it('keeps a sub-path an intranet instance is served under', () => {
    expect(normalizeGitLabInstance('https://gitlab.example.com/gitlab/')).toBe('https://gitlab.example.com/gitlab');
    expect(normalizeGitLabInstance('http://127.0.0.1:8080/gitlab')).toBe('http://127.0.0.1:8080/gitlab');
  });

  it('rejects insecure remote hosts and non-origin URLs', () => {
    expect(() => normalizeGitLabInstance('http://gitlab.example.com')).toThrow('must use HTTPS');
    expect(() => normalizeGitLabInstance('https://gitlab.example.com/group?ref=main')).toThrow('must be an origin or a plain path');
    expect(() => normalizeGitLabInstance('https://user:pass@gitlab.example.com')).toThrow('must be an origin or a plain path');
    expect(() => normalizeGitLabInstance('http://93.184.216.34')).toThrow('must use HTTPS');
    expect(() => normalizeGitLabInstance('http://172.32.0.2')).toThrow('must use HTTPS');
    expect(() => normalizeGitLabInstance('http://[2001:db8::1]')).toThrow('must use HTTPS');
    expect(() => normalizeGitLabInstance('http://[fd::1]')).toThrow('must use HTTPS');
    expect(() => normalizeGitLabInstance('http://fd.example.com')).toThrow('must use HTTPS');
    expect(() => normalizeGitLabInstance('http://lan.example.com')).toThrow('must use HTTPS');
  });

  it('accepts a plain-HTTP origin the resolved allowlist names', () => {
    const insecureOrigins = new Set(['http://gitlab.example.com']);
    expect(normalizeGitLabInstance('http://GitLab.Example.com/', { insecureOrigins })).toBe('http://gitlab.example.com');
    // Exact origins only: a different port is a different instance.
    expect(() => normalizeGitLabInstance('http://gitlab.example.com:8443', { insecureOrigins })).toThrow('must use HTTPS');
    expect(() => normalizeGitLabInstance('http://other.example.com', { insecureOrigins })).toThrow('must use HTTPS');
  });
});

describe('plain HTTP on a private network', () => {
  it('is taken only by callers that ask for it', () => {
    expect(() => normalizeOriginInstance('http://192.168.1.20', { label: 'Alias' })).toThrow('must use HTTPS');
    expect(normalizeOriginInstance('http://localhost:3000', { label: 'Alias' })).toBe('http://localhost:3000');
    expect(normalizeOriginInstance('http://192.168.1.20', { label: 'Gitea', privateHttp: true })).toBe('http://192.168.1.20');
  });

  it('marks only non-loopback HTTP origins as needing the user allowance', () => {
    expect(isInsecureHttpOrigin('http://192.168.1.20')).toBe(true);
    expect(isInsecureHttpOrigin('http://localhost:3000')).toBe(false);
    expect(isInsecureHttpOrigin('https://192.168.1.20')).toBe(false);
  });
});
