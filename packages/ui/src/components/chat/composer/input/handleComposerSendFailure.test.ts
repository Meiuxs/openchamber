import { beforeEach, describe, expect, test } from 'bun:test';
import { toast as sonnerToast } from 'sonner';
import type { AttachedFile } from '@/stores/types/sessionTypes';
import { handleComposerSendFailure } from './handleComposerSendFailure';
import { useInputStore } from '@/sync/input-store';
import { markAmbiguousTransportFailure, markUndeliveredTransportFailure } from '@/lib/relay/transport-error';
import { createChatDraftIdentity } from '@/lib/chatDraftPersistence';
import { createComposerText } from '../state/composerText';
import { normalizeOpencodeError } from '@/lib/opencode/client';
import { DraftSendError } from '@/sync/session-ui-store';

const draft = createChatDraftIdentity('local', '/repo', 'ses_1');
const attachment: AttachedFile = {
  id: 'file_1', file: new File(['note'], 'notes.txt'), dataUrl: '', mimeType: 'text/plain', filename: 'notes.txt', size: 4, source: 'local',
};

const toastTitles = () => sonnerToast.getHistory().map((entry) => ('title' in entry ? entry.title : undefined));

const fail = (error: Error) => {
  const restoredText: unknown[] = [];
  const restoredFiles: AttachedFile[] = [];
  useInputStore.setState({ restoreAttachedFiles: (files) => { restoredFiles.push(...files); } });
  handleComposerSendFailure(error, {
    currentChatDraftIdentityRef: { current: draft },
    composerText: createComposerText(''),
    t: (key: string) => key,
    handoffDraft: () => {},
    restoreDraft: () => {},
    chatDraftIdentity: draft,
    sessionFolder: { tracked: false, missing: false, confirmed: false, recheck: () => {}, markMissing: () => {}, clearSendMark: () => {} },
    isBtwActive: false,
    allAttachments: [attachment],
    submitRuntimeKey: 'local',
    restoreConsumedContext: () => {},
    restoreComposerText: (target) => { restoredText.push(target); },
  });
  return { restoredText, restoredFiles };
};

beforeEach(() => {
  sonnerToast.dismiss();
});

describe('handleComposerSendFailure after a prompt lost to the network', () => {
  test('a response lost through the confirmation read returns the draft and files with a localized failure', () => {
    const before = toastTitles().length;
    const { restoredText, restoredFiles } = fail(markAmbiguousTransportFailure(new Error('session.prompt failed: transport failure')));
    expect(restoredText).toEqual([draft]);
    expect(restoredFiles).toEqual([attachment]);
    expect(toastTitles().slice(before)).toEqual(['chat.chatInput.toast.messageSendFailed']);
  });

  test('OpenCode unreachable through every resend returns the draft and files with a localized failure', () => {
    const before = toastTitles().length;
    const { restoredText, restoredFiles } = fail(markUndeliveredTransportFailure(new Error('session.prompt failed (503): OpenCode could not be reached')));
    expect(restoredText).toEqual([draft]);
    expect(restoredFiles).toEqual([attachment]);
    expect(toastTitles().slice(before)).toEqual(['chat.chatInput.toast.messageSendFailed']);
  });
});

describe('handleComposerSendFailure when OpenCode cannot load a skill', () => {
  test('an MCP skill its server fails to serve returns the draft with a localized failure', () => {
    const before = toastTitles().length;
    // The generated client throws a declared error as an Error carrying the response body.
    const declared = Object.assign(new Error('Failed to load SKILL.md of MCP skill docs:pdf: read failed'), { _tag: 'SkillLoadError', skill: 'docs:pdf' });
    const { restoredText } = fail(normalizeOpencodeError('session.prompt', declared));
    expect(restoredText).toEqual([draft]);
    expect(toastTitles().slice(before)).toEqual(['chat.chatInput.toast.skillLoadFailed']);
  });
});

type SendFailureOverrides = Partial<Parameters<typeof handleComposerSendFailure>[1]>;

describe('handleComposerSendFailure with per-session SQL context', () => {
  const context = (overrides: SendFailureOverrides = {}) => ({
    currentChatDraftIdentityRef: { current: draft },
    composerText: createComposerText(''),
    t: (key: string) => key,
    handoffDraft: () => {},
    restoreDraft: () => {},
    chatDraftIdentity: draft,
    sessionFolder: { tracked: false, missing: false, confirmed: false, recheck: () => {}, markMissing: () => {}, clearSendMark: () => {} },
    isBtwActive: false,
    allAttachments: [],
    submitRuntimeKey: 'local',
    restoreConsumedContext: () => {},
    restoreComposerText: () => {},
    ...overrides,
  });

  test('a failed send puts the consumed session context back', () => {
    const restored: number[] = [];
    handleComposerSendFailure(new Error('send failed'), context({ restoreSessionParts: () => { restored.push(1); } }));
    expect(restored).toHaveLength(1);
  });

  test('a failed automatic BTW send leaves the session context alone', () => {
    const restored: number[] = [];
    handleComposerSendFailure(
      new DraftSendError('ses_btw', '/repo', false, new Error('fork failed')),
      context({ isBtwActive: true, keepComposerDraft: true, restoreSessionParts: () => { restored.push(1); } }),
    );
    expect(restored).toHaveLength(0);
  });
});

describe('handleComposerSendFailure after an Explain submission', () => {
  test('a failed automatic BTW send leaves the reader draft and its stored copy untouched', () => {
    const handoffs: unknown[][] = [];
    const restores: unknown[][] = [];
    const composerRestores: unknown[][] = [];
    handleComposerSendFailure(
      new DraftSendError('ses_btw', '/repo', false, new Error('fork failed')),
      {
        currentChatDraftIdentityRef: { current: draft },
        composerText: createComposerText('my own side question'),
        t: (key: string) => key,
        handoffDraft: (identity, text) => { handoffs.push([identity, text]); },
        restoreDraft: (identity, text) => { restores.push([identity, text]); },
        chatDraftIdentity: draft,
        sessionFolder: { tracked: false, missing: false, confirmed: false, recheck: () => {}, markMissing: () => {}, clearSendMark: () => {} },
        isBtwActive: true,
        allAttachments: [],
        submitRuntimeKey: 'local',
        restoreConsumedContext: () => {},
        restoreComposerText: (target) => { composerRestores.push([target]); },
        keepComposerDraft: true,
      },
    );
    expect(handoffs).toHaveLength(0);
    expect(restores).toHaveLength(0);
    expect(composerRestores).toHaveLength(0);
  });
});
