import { describe, expect, mock, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { I18nProvider } from '@/lib/i18n';

import { makeRun } from './runFixture';

// The real dialog portals its content; the confirmation text is what these
// tests read, so a plain wrapper keeps them honest without a browser.
mock.module('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: React.ReactNode }) => (open ? <div>{children}</div> : null),
  DialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogDescription: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogFooter: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const { ActionDialog } = await import('./ActionDialog');

type Props = Parameters<typeof ActionDialog>[0];

const accounts = [
  { accountId: 'a', username: 'a' },
  { accountId: 'b', username: 'b' },
];

const render = (overrides: Partial<Props> = {}) => renderToStaticMarkup(
  <I18nProvider>
    <ActionDialog
      pending={{ run: makeRun({ iid: 1 }), action: 'approve', kind: 'comment', projectLabel: 'openchamber' }}
      accounts={accounts}
      accountId="a"
      submitting={false}
      onAccountChange={() => undefined}
      onCancel={() => undefined}
      onConfirm={() => undefined}
      {...overrides}
    />
  </I18nProvider>,
);

describe('the action confirmation', () => {
  test('lets the person choose which account acts when more than one can', () => {
    const html = render();

    expect(html).toContain('data-slot="select-trigger"');
    expect(html).toContain('aria-label="Act as"');
    expect(html).toContain('>a</span>');
  });

  test('does not ask when there is only one account', () => {
    const html = render({ accounts: [accounts[0]] });

    expect(html).not.toContain('data-slot="select-trigger"');
  });

  test('shows the exact comment that will be posted', () => {
    expect(render()).toContain('/ai-approve');
  });

  test('shows the labels a reset adds and removes', () => {
    const html = render({ pending: { run: makeRun({ iid: 1 }), action: 'reset', kind: 'labels', projectLabel: 'openchamber' } });

    expect(html).toContain('+ ai-ready');
    expect(html).toContain('− ai-blocked');
  });

  test('shows the labels a cancel adds and removes', () => {
    const html = render({ pending: { run: makeRun({ iid: 1 }), action: 'cancel', kind: 'labels', projectLabel: 'openchamber' } });

    expect(html).toContain('+ ai-blocked');
    expect(html).toContain('− ai-working');
  });

  test('names the account the action will be cast as', () => {
    expect(render()).toContain('as @a');
  });

  test('refuses a second confirm while the first is in flight', () => {
    const html = render({ submitting: true });

    expect(/<button[^>]*disabled=""[^>]*>Approve<\/button>/.test(html)).toBe(true);
  });
});
