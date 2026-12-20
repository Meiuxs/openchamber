import React from 'react';
import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import { I18nProvider } from '@/lib/i18n';
import type { CodeGraphStatus } from '@/lib/codegraph/types';

const { CodeGraphIndexDialogBody } = await import('./CodeGraphIndexDialog');

const render = (status: CodeGraphStatus) => renderToStaticMarkup(
  <I18nProvider>
    <CodeGraphIndexDialogBody
      status={status}
      selected={[]}
      onToggle={() => {}}
      onIndex={() => {}}
      onDecision={() => {}}
    />
  </I18nProvider>,
);

describe('CodeGraphIndexDialogBody', () => {
  test('lists discovered subprojects and offers to index them', () => {
    const markup = render({
      directory: '/plain',
      resolution: {
        kind: 'candidates',
        base: '/plain',
        candidates: [
          { path: '/plain/api', relativePath: 'api', reason: 'manifest' },
          { path: '/plain/web', relativePath: 'web', reason: 'manifest' },
        ],
      },
      phase: 'idle',
      decision: null,
      error: null,
    });

    expect(markup).toContain('api');
    expect(markup).toContain('web');
    expect(markup).toContain('Index selected folders');
    expect(markup).toContain('Index the whole project');
    expect(markup).not.toContain('No subdirectories');
  });

  test('does not offer a parent index over already indexed subprojects', () => {
    const markup = render({
      directory: '/workspace',
      resolution: {
        kind: 'candidates',
        base: '/workspace',
        candidates: [
          { path: '/workspace/api', relativePath: 'api', reason: 'indexed' },
          { path: '/workspace/web', relativePath: 'web', reason: 'indexed' },
        ],
      },
      phase: 'idle',
      decision: null,
      error: null,
    });

    expect(markup).toContain('api');
    expect(markup).not.toContain('Index the whole project');
    expect(markup).toContain('Index selected folders');
  });

  test('does not offer a parent index when only some subprojects are already indexed', () => {
    const markup = render({
      directory: '/plain',
      resolution: {
        kind: 'candidates',
        base: '/plain',
        candidates: [
          { path: '/plain/api', relativePath: 'api', reason: 'indexed' },
          { path: '/plain/web', relativePath: 'web', reason: 'manifest' },
        ],
      },
      phase: 'idle',
      decision: null,
      error: null,
    });

    expect(markup).not.toContain('Index the whole project');
    expect(markup).toContain('Index selected folders');
  });

  test('says so when a non-Git project has no candidate subprojects', () => {
    const markup = render({
      directory: '/plain',
      resolution: { kind: 'empty', base: '/plain', eligible: false },
      phase: 'idle',
      decision: null,
      error: null,
    });

    expect(markup).toContain('No subdirectories look like independent projects.');
    expect(markup).toContain('Index the whole project');
  });

  test('surfaces the failure reason and never pretends the index exists', () => {
    const markup = render({
      directory: '/plain',
      resolution: { kind: 'empty', base: '/plain', eligible: false },
      phase: 'failed',
      decision: null,
      error: 'kernel missing',
    });

    expect(markup).toContain('Indexing failed: kernel missing');
  });
});
