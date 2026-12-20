import React from 'react';
import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import { I18nProvider } from '@/lib/i18n';
import type { CodeGraphRuntimeInfo, CodeGraphStatus } from '@/lib/codegraph/types';

const { CodeGraphSettingsRowBody, CodeGraphInstallControlBody, CodeGraphCleanupControlBody, CodeGraphManagedControlBody } = await import('./CodeGraphSettingsRow');

const runtime = (overrides: Partial<CodeGraphRuntimeInfo> = {}): CodeGraphRuntimeInfo => ({
  found: true,
  source: 'managed',
  version: '1.6.7',
  minVersion: '1.6.3',
  recommendedVersion: '1.6.7',
  outdated: false,
  node: { binary: '/n', version: '24.19.0', source: 'host', supported: true },
  registry: { url: null, source: 'default', required: false },
  ...overrides,
});

const status = (overrides: Partial<CodeGraphStatus> = {}): CodeGraphStatus => ({
  directory: '/project',
  resolution: { kind: 'indexed', root: '/project', viaSubScan: false },
  phase: 'ready',
  decision: 'indexed',
  error: null,
  runtime: runtime(),
  health: null,
  healthProbing: false,
  ...overrides,
});

const render = (
  value: CodeGraphStatus,
  onReindex?: () => void,
  cleanupScope?: { directory: string; root: string },
  actionError?: string | null,
) => renderToStaticMarkup(
  <I18nProvider>
    <CodeGraphSettingsRowBody status={value} onReindex={onReindex} cleanupScope={cleanupScope} actionError={actionError} />
  </I18nProvider>,
);

const health = (overrides: Partial<NonNullable<CodeGraphStatus['health']>> = {}) => ({
  probedAt: 1,
  initialized: true,
  indexVersion: '1.6.7',
  stale: false,
  fileCount: 1,
  nodeCount: 2,
  edgeCount: 3,
  lastIndexed: null,
  skippedFiles: [],
  sizeBytes: 1024,
  ...overrides,
});

describe('CodeGraphSettingsRowBody', () => {
  test('says the CLI is missing when no runtime was found', () => {
    const markup = render(status({ runtime: runtime({ found: false, source: null, version: null }) }));

    expect(markup).toContain('CodeGraph CLI was not found');
  });

  test('shows the installed version and source', () => {
    const markup = render(status());

    expect(markup).toContain('1.6.7');
    expect(markup).toContain('managed');
  });

  test('shows the actual index root and where it came from', () => {
    const markup = render(status({
      directory: 'D:/Work/app',
      resolution: {
        kind: 'indexed',
        root: 'D:/Work',
        viaSubScan: false,
        source: 'ancestor',
      },
    }));

    expect(markup).toContain('D:/Work');
    expect(markup).toContain('parent project');
  });

  test('explains when a user-configured CodeGraph MCP server is kept', () => {
    const markup = render(status({ runtime: runtime({ userMcpConflict: true }) }));

    expect(markup).toContain('Your own CodeGraph MCP server is configured');
  });

  test('warns when the installed version is below the minimum', () => {
    const markup = render(status({ runtime: runtime({ version: '1.6.0', outdated: true }) }));

    expect(markup).toContain('older than the supported minimum');
    expect(markup).toContain('1.6.3');
  });

  test('warns when the node runtime is unsupported', () => {
    const markup = render(status({
      runtime: runtime({ node: { binary: '/n', version: '26.0.0', source: 'host', supported: false } }),
    }));

    expect(markup).toContain('outside the supported range');
  });

  test('offers a rebuild when the index is stale', () => {
    const markup = render(status({
      health: {
        probedAt: 1,
        initialized: true,
        indexVersion: '1.6.0',
        stale: true,
        fileCount: 1,
        nodeCount: 2,
        edgeCount: 3,
        lastIndexed: null,
        skippedFiles: [],
        sizeBytes: 1024,
      },
    }), () => {});

    expect(markup).toContain('older CodeGraph version');
    expect(markup).toContain('Rebuild index');
  });

  test('does not offer a rebuild without an indexed root', () => {
    const markup = render(status({
      resolution: { kind: 'empty', base: '/project', eligible: true },
      phase: 'idle',
    }), () => {});

    expect(markup).not.toContain('Rebuild index');
  });

  test('offers to build an index for an eligible project that has none', () => {
    const markup = render(status({
      directory: '/project',
      resolution: { kind: 'empty', base: '/project', eligible: true },
      phase: 'idle',
      decision: 'dismissed',
    }));

    expect(markup).toContain('Build index');
    expect(markup).not.toContain('Rebuild index');
  });

  test('does not offer to build an index when the Node runtime cannot run CodeGraph', () => {
    const markup = render(status({
      resolution: { kind: 'empty', base: '/project', eligible: true },
      runtime: runtime({ node: { binary: '/n', version: '26.0.0', source: 'host', supported: false } }),
      phase: 'idle',
    }));

    expect(markup).not.toContain('Build index');
  });

  test('offers the install when no CLI was found', () => {
    const markup = render(status({ runtime: runtime({ found: false, source: null, version: null }) }));

    expect(markup).toContain('Install CodeGraph');
  });

  test('warns and offers cleanup when the index is larger than 2 GB', () => {
    const markup = render(
      status({ health: health({ sizeBytes: 3 * 1024 ** 3 }) }),
      undefined,
      { directory: '/project', root: '/project' },
    );

    expect(markup).toContain('more than the 2 GB guideline');
    expect(markup).toContain('Clean up index');
  });

  test('does not warn about size below the 2 GB guideline', () => {
    const markup = render(
      status({ health: health({ sizeBytes: 2 * 1024 ** 3 - 1 }) }),
      undefined,
      { directory: '/project', root: '/project' },
    );

    expect(markup).not.toContain('guideline');
    expect(markup).not.toContain('Clean up index');
  });

  test('offers upgrade and uninstall for a managed install', () => {
    const markup = render(status({ runtime: runtime({ version: '1.6.3', outdated: true }) }));

    expect(markup).toContain('Upgrade CodeGraph');
    expect(markup).toContain('Uninstall CodeGraph');
  });

  test('never offers to uninstall an install OpenChamber does not manage', () => {
    const markup = render(status({ runtime: runtime({ source: 'global' }) }));

    expect(markup).not.toContain('Uninstall CodeGraph');
  });

  test('does not offer an upgrade for a managed version newer than the recommended one', () => {
    const markup = render(status({ runtime: runtime({ version: '1.6.8' }) }));

    expect(markup).not.toContain('Upgrade CodeGraph');
    expect(markup).toContain('Uninstall CodeGraph');
  });

  test('offers the managed copy when a global CLI is outdated', () => {
    const markup = render(status({ runtime: runtime({ source: 'global', version: '1.6.0', outdated: true }) }));

    expect(markup).toContain('Install CodeGraph 1.6.7');
    expect(markup).toContain('install its own copy');
  });

  test('offers the managed copy when the node runtime is unsupported', () => {
    const markup = render(status({
      runtime: runtime({ source: 'path', node: { binary: '/n', version: '26.0.0', source: 'host', supported: false } }),
    }));

    expect(markup).toContain('Install CodeGraph 1.6.7');
  });

  test('does not offer a managed copy when the managed install is current', () => {
    const markup = render(status());

    expect(markup).not.toContain('Install CodeGraph 1.6.7');
  });

  test('shows the failure of a settings action', () => {
    const markup = render(status(), undefined, undefined, 'CodeGraph request failed: 400');

    expect(markup).toContain('Could not apply the change');
    expect(markup).toContain('CodeGraph request failed: 400');
  });

  test('reports an empty index as zero bytes', () => {
    const markup = render(status({ health: health({ sizeBytes: 0 }) }));

    expect(markup).toContain('0 B');
    expect(markup).not.toContain('1 KB');
  });

  test('lists the paths that were skipped while indexing', () => {
    const markup = render(status({
      health: health({ skippedFiles: ['dist/a.js', 'vendor/b.js'] }),
    }));

    expect(markup).toContain('dist/a.js');
    expect(markup).toContain('vendor/b.js');
  });
});

describe('CodeGraphCleanupControlBody', () => {
  const control = (confirming: boolean) => renderToStaticMarkup(
    <I18nProvider>
      <CodeGraphCleanupControlBody confirming={confirming} onRequest={() => {}} onConfirm={() => {}} />
    </I18nProvider>,
  );

  test('offers the cleanup without confirming first', () => {
    const markup = control(false);

    expect(markup).toContain('Clean up index');
    expect(markup).not.toContain('cannot be undone');
  });

  test('renders the confirmation before deleting the index', () => {
    const markup = control(true);

    expect(markup).toContain('cannot be undone');
    expect(markup).toContain('Delete the index');
  });
});

describe('CodeGraphManagedControlBody', () => {
  const control = (upgradeAvailable: boolean, confirming = false) => renderToStaticMarkup(
    <I18nProvider>
      <CodeGraphManagedControlBody
        upgradeAvailable={upgradeAvailable}
        confirming={confirming}
        onUpgrade={() => {}}
        onRequestUninstall={() => {}}
        onConfirmUninstall={() => {}}
      />
    </I18nProvider>,
  );

  test('offers an upgrade when a newer version is recommended', () => {
    expect(control(true)).toContain('Upgrade CodeGraph');
  });

  test('does not offer an upgrade when the installed version is current', () => {
    const markup = control(false);

    expect(markup).not.toContain('Upgrade CodeGraph');
    expect(markup).toContain('Uninstall CodeGraph');
  });

  test('asks for confirmation before removing the managed install', () => {
    const markup = control(true, true);

    expect(markup).toContain('cannot be undone');
    expect(markup).not.toContain('Upgrade CodeGraph');
  });
});

describe('CodeGraphInstallControlBody', () => {
  const control = (npm: { found: boolean; command: string | null } | null, reason: 'npm-missing' | 'registry-required' | null) => renderToStaticMarkup(
    <I18nProvider>
      <CodeGraphInstallControlBody
        npm={npm}
        policy={{ enterpriseMode: true, installAllowed: reason === null, reason }}
        onOpen={() => {}}
      />
    </I18nProvider>,
  );

  test('offers the install when npm and a registry are available', () => {
    const markup = control({ found: true, command: 'npm' }, null);

    expect(markup).toContain('Install CodeGraph');
  });

  test('explains a missing npm instead of offering the install', () => {
    const markup = control({ found: false, command: null }, 'npm-missing');

    expect(markup).toContain('npm was not found');
    expect(markup).not.toContain('Install CodeGraph');
  });

  test('explains that enterprise mode needs a registry', () => {
    const markup = control({ found: true, command: 'npm' }, 'registry-required');

    expect(markup).toContain('requires a configured npm registry');
    expect(markup).not.toContain('Install CodeGraph');
  });
});
