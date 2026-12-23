import React from 'react';
import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nProvider } from '@/lib/i18n';
const { ThemeSystemProvider } = await import('@/contexts/ThemeSystemContext');
import type { TokenUsageInfo } from '@/lib/opencode/model';
import type { ChatMessageEntry, TurnGroupingContext, TurnRecord } from '../../lib/turns/types';
import { messageRowInputs, turnMessageState } from '../../timeline/turnMessageRows';
import { AssistantTurnFooter } from './AssistantTurnFooter';
import type { TurnUsage } from '../../fork/turn-usage/turnUsage';

const usage: TurnUsage = {
    input: 150,
    output: 65,
    reasoning: 0,
    cacheRead: 1850,
    cacheWrite: 0,
    total: 2065,
    cacheHitPercent: 92.5,
    providerID: 'magpie',
    modelID: 'opencode-go/deepseek-v4.1-flash',
};

const base: TurnGroupingContext = {
    turnId: 'turn',
    isFirstAssistantInTurn: true,
    isLastAssistantInTurn: true,
    isLatestTurn: true,
    isWorking: false,
    hasTools: false,
    hasReasoning: false,
};

const props = {
    footerFactsRef: { current: null },
    footerModelName: 'Fixture stream, seeding speed',
    footerProviderID: 'fixture',
    footerAgentName: 'build',
    footerEffortLabel: null,
    turnDurationText: '2m 58s',
    footerTimestamp: '12:00',
    alwaysShowMessageActions: false,
    isTouchContext: false,
    actionSheetOpen: false,
    setActionSheetOpen: () => {},
    actionButtons: null,
    isMiniChatSurface: false,
    isLastAssistantInTurn: true,
    hasStopFinish: true,
    footerSheetActions: [],
};

const render = (footerProps: React.ComponentProps<typeof AssistantTurnFooter>) =>
    renderToStaticMarkup(<I18nProvider><ThemeSystemProvider><AssistantTurnFooter {...footerProps} /></ThemeSystemProvider></I18nProvider>);

describe('turn usage in the footer', () => {
    test('the pill sits between the agent and the duration', () => {
        const html = render({ ...props, turnGroupingContext: { ...base, turnUsage: usage } });
        expect(html).toContain('data-turn-usage');
        expect(html.indexOf('data-turn-usage')).toBeGreaterThan(html.indexOf('build'));
        expect(html.indexOf('data-turn-usage')).toBeLessThan(html.indexOf('2m 58s'));
    });

    test('an error turn with no duration still shows the pill last', () => {
        const html = render({ ...props, turnDurationText: undefined, turnGroupingContext: { ...base, turnUsage: usage } });
        expect(html).toContain('data-turn-usage');
        expect(html.indexOf('data-turn-usage')).toBeGreaterThan(html.indexOf('build'));
    });

    test('a turn without usage shows no pill', () => {
        expect(render({ ...props, turnGroupingContext: base })).not.toContain('data-turn-usage');
    });
});

describe('turn usage in the turn projection', () => {
    const entry = (id: string, tokens?: TokenUsageInfo): ChatMessageEntry => ({
        info: {
            id,
            sessionID: 'session',
            role: 'assistant',
            agent: 'build',
            providerID: 'fixture',
            modelID: 'fixture/model',
            time: { created: 1000, completed: 2000 },
            finish: 'stop',
            tokens,
        },
        parts: [],
    });

    const turnRecord: TurnRecord = {
        turnId: 'turn',
        userMessageId: 'user',
        userMessage: { info: { id: 'user', sessionID: 'session', role: 'user', time: { created: 500 } }, parts: [] },
        messages: [],
        assistantMessageIds: ['a1', 'a2'],
        assistantMessages: [
            entry('a1', { input: 100, output: 40, reasoning: 0, cache: { read: 900, write: 0 } }),
            entry('a2'),
        ],
        activityParts: [],
        summary: {},
        hasTools: false,
        hasReasoning: false,
        stream: { isStreaming: false, isRetrying: false },
    };

    test('the last assistant message carries the summed usage of the turn', () => {
        const inputs = messageRowInputs(turnRecord, turnMessageState(turnRecord, null), turnRecord.assistantMessages[1], {
            isLastTurn: true,
            sessionIsWorking: false,
        });
        expect(inputs.turnGroupingContext?.turnUsage?.total).toBe(1040);
    });

    test('a turn whose steps report no tokens carries no usage', () => {
        const withoutTokens: TurnRecord = {
            ...turnRecord,
            assistantMessages: [entry('a1')],
            assistantMessageIds: ['a1'],
        };
        const inputs = messageRowInputs(withoutTokens, turnMessageState(withoutTokens, null), withoutTokens.assistantMessages[0], {
            isLastTurn: true,
            sessionIsWorking: false,
        });
        expect(inputs.turnGroupingContext?.turnUsage).toBeUndefined();
    });
});
