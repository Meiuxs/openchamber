import React from 'react';
import { z } from 'zod';
import type { ToolInput, ToolPart as ToolPartType } from '@/lib/opencode/model';
import { useI18n } from '@/lib/i18n';
import { ComposerPromptReadOnlyContext } from '@/lib/dictation/composerRecording';
import { useChatSessionSelection } from '../../../chatColumnSession';
import { useChatSurfaceMode } from '../../../useChatSurfaceMode';
import { buildExplainPrompt, requestBtwExplanation } from '../../../lib/btwExplain';
import { getToolOutput } from '../toolOutput';
import type { ToolRowHeader } from './types';

const shellInputSchema = z.object({ command: z.string() });

const readCommand = (input: ToolInput): string => shellInputSchema.safeParse(input).data?.command ?? '';

export const useShellExplainAction = (part: ToolPartType): ToolRowHeader['explain'] => {
    const { t } = useI18n();
    const surface = useChatSurfaceMode();
    const promptReadOnly = React.useContext(ComposerPromptReadOnlyContext);
    const { sessionId: currentSessionId } = useChatSessionSelection();
    const state = part.state;
    const command = readCommand(state.input);
    const metadataOutput = 'metadata' in state ? state.metadata?.output : undefined;
    const output = getToolOutput(part.tool, 'output' in state ? state.output : undefined, metadataOutput, state.status) ?? '';
    const enabled = surface === 'default' && !promptReadOnly
        && currentSessionId === part.sessionID && command.trim().length > 0;

    const onExplain = React.useCallback(() => {
        if (!enabled || !currentSessionId) return;
        requestBtwExplanation(currentSessionId, buildExplainPrompt({
            kind: 'command',
            instruction: t('chat.explain.prompt.command'),
            command,
            output,
        }));
    }, [command, currentSessionId, enabled, output, t]);

    return React.useMemo(
        () => (enabled ? { onExplain, ariaLabel: t('chat.toolPart.explainTitle') } : undefined),
        [enabled, onExplain, t],
    );
};
