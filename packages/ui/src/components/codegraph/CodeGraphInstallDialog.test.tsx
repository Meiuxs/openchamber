import React from 'react';
import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import { I18nProvider } from '@/lib/i18n';
import type {
  CodeGraphInstallInfo,
  CodeGraphNpmInfo,
  CodeGraphPolicyInfo,
  CodeGraphRuntimeInfo,
} from '@/lib/codegraph/types';

const { CodeGraphInstallDialogBody } = await import('./CodeGraphInstallDialog');

const runtime = (overrides: Partial<CodeGraphRuntimeInfo> = {}): CodeGraphRuntimeInfo => ({
  found: false,
  source: null,
  version: null,
  minVersion: '1.6.3',
  recommendedVersion: '1.6.7',
  outdated: false,
  node: { binary: '/node', version: '24.19.0', source: 'host', supported: true },
  registry: { url: 'https://mirror.example/', source: 'policy', required: true },
  ...overrides,
});

const install = (overrides: Partial<CodeGraphInstallInfo> = {}): CodeGraphInstallInfo => ({
  state: 'idle',
  jobId: null,
  version: null,
  startedAt: null,
  finishedAt: null,
  error: null,
  lines: [],
  ...overrides,
});

const npm = (overrides: Partial<CodeGraphNpmInfo> = {}): CodeGraphNpmInfo => ({ found: true, command: 'npm', ...overrides });

const policy = (overrides: Partial<CodeGraphPolicyInfo> = {}): CodeGraphPolicyInfo => ({
  enterpriseMode: true,
  installAllowed: true,
  reason: null,
  ...overrides,
});

const render = (props: Partial<React.ComponentProps<typeof CodeGraphInstallDialogBody>> = {}) => renderToStaticMarkup(
  <I18nProvider>
    <CodeGraphInstallDialogBody
      runtime={runtime()}
      install={install()}
      npm={npm()}
      policy={policy()}
      now={1_000_000}
      onStart={() => {}}
      onCancel={() => {}}
      {...props}
    />
  </I18nProvider>,
);

describe('CodeGraphInstallDialogBody', () => {
  test('offers the install when npm and a registry are available', () => {
    const markup = render();

    expect(markup).toContain('Install CodeGraph');
    expect(markup).toContain('1.6.7');
    expect(markup).toContain('https://mirror.example/');
  });

  test('explains a missing npm instead of offering the install', () => {
    const markup = render({ npm: npm({ found: false }), policy: policy({ installAllowed: false, reason: 'npm-missing' }) });

    expect(markup).toContain('npm was not found');
    expect(markup).not.toContain('Install CodeGraph');
  });

  test('explains that enterprise mode needs a registry', () => {
    const markup = render({
      runtime: runtime({ registry: { url: null, source: 'default', required: true } }),
      policy: policy({ installAllowed: false, reason: 'registry-required' }),
    });

    expect(markup).toContain('requires a configured npm registry');
    expect(markup).not.toContain('Install CodeGraph');
  });

  test('shows elapsed time, the log tail and a cancel action while installing', () => {
    const markup = render({
      install: install({
        state: 'installing',
        jobId: 'job-1',
        version: '1.6.7',
        startedAt: 1_000_000 - 12_000,
        lines: ['http fetch GET 200 https://mirror.example/@colbymchenry/codegraph 12ms'],
      }),
    });

    expect(markup).toContain('Installing CodeGraph');
    expect(markup).toContain('0:12');
    expect(markup).toContain('http fetch GET 200 https://mirror.example/@colbymchenry/codegraph 12ms');
    expect(markup).toContain('Cancel install');
  });

  test('turns a mirror failure into a sentence a person can act on', () => {
    const markup = render({
      install: install({
        state: 'failed',
        version: '1.6.7',
        finishedAt: 1_000_000,
        error: { code: 'npm-failed', message: 'npm exited with code 1.', reason: 'version-not-found' },
        lines: ['npm error code E404', 'npm error 404 Not Found - GET https://mirror.example/@colbymchenry/codegraph'],
      }),
    });

    expect(markup).toContain('The configured registry has no CodeGraph 1.6.7');
    expect(markup).not.toContain('npm-failed');
    expect(markup).toContain('Show npm output');
    expect(markup).toContain('npm error code E404');
  });

  test('falls back to the npm message when the log explains nothing', () => {
    const markup = render({
      install: install({
        state: 'failed',
        version: '1.6.7',
        finishedAt: 1_000_000,
        error: { code: 'npm-failed', message: 'npm exited with code 1.', reason: 'unknown' },
      }),
    });

    expect(markup).toContain('npm exited with code 1.');
    expect(markup).not.toContain('npm-failed');
  });

  test('says an existing CLI is replaced by the managed copy', () => {
    const markup = render({
      runtime: runtime({ found: true, source: 'global', version: '1.6.0', outdated: true }),
    });

    expect(markup).toContain('will use its managed copy instead of the CodeGraph 1.6.0');
  });

  test('shows a cancelled install with a way to start again', () => {
    const markup = render({
      install: install({
        state: 'cancelled',
        version: '1.6.7',
        finishedAt: 1_000_000,
        error: { code: 'cancelled', message: 'Installation was cancelled.' },
      }),
    });

    expect(markup).toContain('The install was cancelled. Nothing was changed.');
    expect(markup).toContain('Install');
  });

  test('shows an action error from the store', () => {
    const markup = render({ actionError: 'Another CodeGraph install is already running.' });

    expect(markup).toContain('Another CodeGraph install is already running.');
  });
});
