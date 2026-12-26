import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { installHookTestDom } from '@/components/session/sidebar/test-utils/testDom';
import { createComposerText } from '../../state/composerText';
import { useComposerCompletions } from '../useComposerCompletions';

type FakeEditor = {
  getValue: () => string;
  getSelection: () => { start: number; end: number };
  focus: () => void;
  replaceRange: (from: number, to: number, insert: string) => void;
};

describe('useComposerCompletions database selection', () => {
  let dom: ReturnType<typeof installHookTestDom>;
  let root: Root;

  beforeEach(() => {
    dom = installHookTestDom();
    root = createRoot(document.createElement('div'));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    dom.restore();
  });

  test('inserts @db:<handle> without replacing earlier database references', async () => {
    let value = 'Compare @db:dbh_orders with @';
    let cursor = value.length;
    let closed = 0;
    const editor: FakeEditor = {
      getValue: () => value,
      getSelection: () => ({ start: cursor, end: cursor }),
      focus: () => {},
      replaceRange: (from, to, insert) => {
        value = value.slice(0, from) + insert + value.slice(to);
        cursor = from + insert.length;
      },
    };
    let selectDatabase!: (handle: string) => void;

    function Harness() {
      const composerText = createComposerText('');
      const { handleDatabaseSelect } = useComposerCompletions({
        editorState: { composerRef: { current: editor as never } },
        autocompleteState: {
          completingMentionRef: { current: false },
          closeAutocomplete: () => { closed += 1; },
          openAutocomplete: 'mention',
          autocompleteQuery: '',
        },
        draftText: {
          confirmedMentionsRef: { current: new Set() },
          composerText,
          setMessage: () => {},
          currentChatDraftIdentityRef: { current: { runtimeKey: 'host:a', directory: '/repo', sessionId: 'ses-a' } },
        },
        i18n: { t: (key) => key },
        mentionPaths: { toMentionPath: (entry) => entry },
        language: { rememberSessionMentions: () => {} },
        referenceDrafts: { handleGuestAttach: () => {} },
        sessionScope: { currentSessionId: 'ses-a' },
        sendHandlers: { handleSubmitRef: { current: async () => {} } },
      });
      selectDatabase = handleDatabaseSelect;
      return null;
    }

    await act(async () => root.render(<Harness />));
    await act(async () => selectDatabase('dbh_sales'));

    expect(value).toBe('Compare @db:dbh_orders with @db:dbh_sales ');
    expect(closed).toBe(1);

    // Selecting another database updates only the newly typed @reference.
    value += 'and @';
    cursor = value.length;
    await act(async () => selectDatabase(' dbh_archive '));
    expect(value).toBe('Compare @db:dbh_orders with @db:dbh_sales and @db:dbh_archive ');
  });

  test('ignores an empty handle', async () => {
    let replaced = 0;
    const editor: FakeEditor = {
      getValue: () => 'keep @db:dbh_orders',
      getSelection: () => ({ start: 20, end: 20 }),
      focus: () => {},
      replaceRange: () => { replaced += 1; },
    };
    let selectDatabase!: (handle: string) => void;

    function Harness() {
      const composerText = createComposerText('');
      const { handleDatabaseSelect } = useComposerCompletions({
        editorState: { composerRef: { current: editor as never } },
        autocompleteState: {
          completingMentionRef: { current: false },
          closeAutocomplete: () => {},
          openAutocomplete: 'mention',
          autocompleteQuery: '',
        },
        draftText: {
          confirmedMentionsRef: { current: new Set() },
          composerText,
          setMessage: () => {},
          currentChatDraftIdentityRef: { current: { runtimeKey: 'host:a', directory: '/repo', sessionId: 'ses-a' } },
        },
        i18n: { t: (key) => key },
        mentionPaths: { toMentionPath: (entry) => entry },
        language: { rememberSessionMentions: () => {} },
        referenceDrafts: { handleGuestAttach: () => {} },
        sessionScope: { currentSessionId: 'ses-a' },
        sendHandlers: { handleSubmitRef: { current: async () => {} } },
      });
      selectDatabase = handleDatabaseSelect;
      return null;
    }

    await act(async () => root.render(<Harness />));
    await act(async () => selectDatabase('   '));
    expect(replaced).toBe(0);
  });
});
