import React, { act } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot, type Root } from 'react-dom/client';

import { I18nProvider } from '@/lib/i18n';
const { ThemeSystemProvider } = await import('@/contexts/ThemeSystemContext');
import { useI18nStore } from '@/lib/i18n/store';
import { useConfigStore } from '@/stores/useConfigStore';
import { createEmptyDirectoryScopedConfig } from '@/stores/config/directorySnapshots';
import type { Agent, TokenUsageInfo } from '@/lib/opencode/model';
import type { ChatMessageEntry, TurnGroupingContext, TurnRecord } from '../../lib/turns/types';
import { messageRowInputs, turnMessageState } from '../../timeline/turnMessageRows';
import { ChatColumnSessionContext } from '../../chatColumnSession';
import { installDom, type TestDom } from '../../engine/native/testing/dom';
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

const agent = (name: string, displayName: string, native = false): Agent => ({
    id: name, name, displayName, native, mode: 'primary', hidden: false,
    request: { settings: {}, headers: {}, body: {} }, permissions: [],
});

const config = useConfigStore.getState();
const catalog = [agent('build', 'Race Engineer', true), agent('reviewer', 'Code Reviewer')];

let dom: TestDom;

let root: Root | undefined;
let container: HTMLDivElement | undefined;

beforeAll(async () => {
    dom = installDom();
});

afterAll(async () => {
    await dom.restore();
});

afterEach(async () => {
    await act(async () => { root?.unmount(); });
    container?.remove();
    root = undefined;
    container = undefined;
    useConfigStore.setState(config, true);
    await useI18nStore.getState().setLocale('en');
});

const label = () => container?.querySelector('[data-fact-priority="1"]')?.textContent;

async function renderFooter(agentName: string | undefined, agents = catalog) {
    useConfigStore.setState({ activeDirectoryKey: '/project', agents });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
        root?.render(
            <I18nProvider><ChatColumnSessionContext.Provider value={{ sessionId: 'session', directory: '/project' }}>
                <AssistantTurnFooter
                    footerFactsRef={React.createRef<HTMLDivElement>()}
                    footerModelName={undefined}
                    footerProviderID={undefined}
                    footerAgentName={agentName}
                    footerEffortLabel={null}
                    turnDurationText={undefined}
                    footerTimestamp={null}
                    alwaysShowMessageActions={false}
                    isTouchContext={false}
                    actionSheetOpen={false}
                    setActionSheetOpen={() => undefined}
                    actionButtons={null}
                    isMiniChatSurface
                    isLastAssistantInTurn={false}
                    hasStopFinish={false}
                    turnGroupingContext={undefined}
                    footerSheetActions={[]}
                />
            </ChatColumnSessionContext.Provider></I18nProvider>,
        );
    });
    return label();
}

describe('assistant turn footer agent', () => {
    test('names the agent the catalog knows, not its runtime id', async () => {
        expect(await renderFooter('build')).toContain('Race Engineer');
    });

    test('names a second catalog agent by its display name', async () => {
        expect(await renderFooter('reviewer')).toContain('Code Reviewer');
    });

    test('keeps an id the catalog does not hold as written', async () => {
        expect(await renderFooter('incident')).toBe('·incident');
    });

    test('draws nothing without an agent', async () => {
        expect(await renderFooter(undefined)).toBeUndefined();
    });

    test('keeps the built-in translation until the catalog arrives with a custom name', async () => {
        await useI18nStore.getState().setLocale('uk');
        expect(await renderFooter('build', [])).toBe('·Розробка');
        await act(async () => useConfigStore.setState({ agents: catalog }));
        expect(label()).toBe('·Race Engineer');
    });

    test('switching the active project does not relabel a transcript of another one', async () => {
        await renderFooter('build');
        const other = [agent('build', 'Chief Mechanic', true)];
        const own = createEmptyDirectoryScopedConfig([], catalog);
        await act(async () => useConfigStore.setState({ activeDirectoryKey: '/other', agents: other, directoryScoped: { '/project': own } }));
        expect(label()).toBe('·Race Engineer');
        await act(async () => useConfigStore.setState({ directoryScoped: {} }));
        expect(label()).toBe('·build');    });
});
