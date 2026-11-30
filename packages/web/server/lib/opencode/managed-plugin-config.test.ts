import { describe, expect, it } from 'vitest';

import { appendManagedMcp } from './managed-plugin-config.js';

describe('appendManagedMcp', () => {
  it('adds a server and keeps unrelated user servers', () => {
    const raw = JSON.stringify({ mcp: { servers: { jira: { type: 'remote', url: 'https://x' } } } });
    const out = JSON.parse(appendManagedMcp(raw, {
      codegraph: { type: 'local', command: ['node', 'cli.js', 'serve', '--mcp'], environment: { DO_NOT_TRACK: '1' } },
    }));
    expect(out.mcp.servers.jira).toEqual({ type: 'remote', url: 'https://x' });
    expect(out.mcp.servers.codegraph.command).toEqual(['node', 'cli.js', 'serve', '--mcp']);
    expect(out.mcp.servers.codegraph.environment).toEqual({ DO_NOT_TRACK: '1' });
  });

  it('replaces a previous managed entry instead of duplicating it', () => {
    const raw = JSON.stringify({ mcp: { servers: { codegraph: { type: 'local', command: ['old'] } } } });
    const out = JSON.parse(appendManagedMcp(raw, { codegraph: { type: 'local', command: ['new'] } }));
    expect(out.mcp.servers.codegraph.command).toEqual(['new']);
  });

  it('creates the mcp section when absent', () => {
    const out = JSON.parse(appendManagedMcp(undefined, { codegraph: { type: 'local', command: ['x'] } }));
    expect(out.mcp.servers.codegraph).toEqual({ type: 'local', command: ['x'] });
  });

  it('leaves the config untouched when there is nothing to inject', () => {
    const raw = JSON.stringify({ mcp: { servers: { jira: { type: 'remote', url: 'https://x' } } } });
    expect(JSON.parse(appendManagedMcp(raw, {}))).toEqual(JSON.parse(raw));
    expect(JSON.parse(appendManagedMcp(undefined, {}))).toEqual({});
  });

  it('refuses a non-object mcp section', () => {
    expect(() => appendManagedMcp(JSON.stringify({ mcp: [] }), { codegraph: { type: 'local', command: ['x'] } })).toThrow(/mcp/);
  });

  it('refuses a non-object mcp.servers section', () => {
    expect(() => appendManagedMcp(JSON.stringify({ mcp: { servers: [] } }), { codegraph: { type: 'local', command: ['x'] } })).toThrow(/mcp/);
  });
});
