import React from 'react';

import { focusChatInput } from '@/components/chat/composer/editor/dom';
import type { TerminalController } from '@/components/terminal/TerminalViewport';
import { toast } from '@/components/ui';
import { readComposerDraftTarget } from '@/hooks/useComposerAddress';
import { copyTextToClipboard } from '@/lib/clipboard';
import { useI18n } from '@/lib/i18n';
import { useTransientFlag } from '@/hooks/useTransientFlag';
import { useInlineCommentDraftStore } from '@/stores/useInlineCommentDraftStore';
import type { TerminalTab } from '@/stores/useTerminalStore';

type Options = {
  controllerRef: React.RefObject<Pick<TerminalController, 'getSelection' | 'getEntireBufferText'> | null>;
  contextDirectory: string | null;
  activeTab: Pick<TerminalTab, 'id' | 'label' | 'terminalSessionId'> | null | undefined;
};

export function useTerminalWholeOutputActions({ controllerRef, contextDirectory, activeTab }: Options) {
  const { t } = useI18n();
  const addContextDraft = useInlineCommentDraftStore((s) => s.addDraft);
  const [selectionCopied, confirmSelectionCopied] = useTransientFlag();

  const handleAttachSelection = React.useCallback(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    let selection = controller.getSelection();
    let wholeOutput = false;
    if (!selection) {
      // No selection reads as "everything the terminal shows": the core
      // selects all, yields the text, and no selection is left behind.
      const whole = controller.getEntireBufferText()?.trimEnd() ?? null;
      if (!whole) {
        toast.info(t('terminalView.toast.emptyTerminal'));
        return;
      }
      wholeOutput = true;
      selection = { text: whole, startLine: 1, endLine: whole.split('\n').length };
    }
    const target = readComposerDraftTarget(contextDirectory);
    if (!target || !activeTab) return;
    const draftId = addContextDraft(target, {
      source: 'terminal',
      fileLabel: activeTab.label,
      startLine: selection.startLine,
      endLine: selection.endLine,
      code: selection.text,
      language: '',
      terminalId: activeTab.terminalSessionId ?? activeTab.id,
      text: '',
    });
    if (!draftId && selection.text.trim()) {
      toast.error(t('inlineComment.toast.noRoom'));
      return;
    }
    if (wholeOutput) toast.success(t('terminalView.toast.wholeOutputAttached'));
    queueMicrotask(focusChatInput);
  }, [activeTab, addContextDraft, contextDirectory, controllerRef, t]);

  const handleCopySelection = React.useCallback(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    let text = controller.getSelection()?.text ?? null;
    let wholeOutput = false;
    if (!text) {
      const whole = controller.getEntireBufferText()?.trimEnd() ?? null;
      if (!whole) {
        toast.info(t('terminalView.toast.emptyTerminal'));
        return;
      }
      text = whole;
      wholeOutput = true;
    }
    void copyTextToClipboard(text).then((result) => {
      if (result.ok) {
        confirmSelectionCopied();
        toast.success(t(wholeOutput ? 'terminalView.toast.wholeOutputCopied' : 'terminalView.toast.selectionCopied'));
      } else {
        toast.error(t('terminalView.toast.copyFailed'));
      }
    });
  }, [confirmSelectionCopied, controllerRef, t]);

  return { handleAttachSelection, handleCopySelection, selectionCopied };
}
