import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import React from 'react';
import { Window } from 'happy-dom';
import type { OverlayHandle, OverlaySink } from '../../engine/native/islandHub';
import type { I18nValue } from '../../engine/native/types';
import type { TurnGroupingContext } from '../../lib/turns/types';
import { createForkTurnUsage, type TurnUsageNativeContext } from './nativeTurnUsage';
import type { TurnUsage } from './turnUsage';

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

const turnBase = {
    turnId: 't',
    isFirstAssistantInTurn: true,
    isLastAssistantInTurn: true,
    isLatestTurn: true,
    isWorking: false,
    hasTools: false,
    hasReasoning: false,
};
const usageTurn: TurnGroupingContext = { ...turnBase, turnUsage: usage };
const noUsageTurn: TurnGroupingContext = turnBase;

type Opened = { anchor: HTMLElement; element: React.ReactElement; closed: boolean };

let dom: Window;
let restored: Map<string, PropertyDescriptor | undefined>;
let fork: ReturnType<typeof createForkTurnUsage> | null;
let opened: Opened[];
let overlays: OverlaySink;

const t: I18nValue['t'] = (key, params) => {
    if (key === 'chat.turnUsage.pill') return `Usage ${params?.tokens} tok`;
    if (key === 'chat.turnUsage.title') return 'Turn usage';
    return key;
};

const context = (): TurnUsageNativeContext => ({ i18n: { t }, overlays });

const pointer = (type: string, pointerType: string): Event => {
    const event = new Event(type);
    Object.defineProperty(event, 'pointerType', { value: pointerType });
    return event;
};

const button = (): Element => {
    const element = fork?.node?.querySelector('button');
    if (!element) throw new Error('the pill has no button');
    return element;
};
const openCount = () => opened.length;

beforeEach(() => {
    dom = new Window();
    restored = new Map();
    for (const [name, value] of Object.entries({
        window: dom,
        document: dom.document,
        HTMLElement: dom.HTMLElement,
        Element: dom.Element,
        Node: dom.Node,
        SVGElement: dom.SVGElement,
        Event: dom.Event,
        IS_REACT_ACT_ENVIRONMENT: true,
    })) {
        restored.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
        Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    }
    opened = [];
    overlays = {
        open(anchor, element): OverlayHandle {
            const record: Opened = { anchor, element, closed: false };
            opened.push(record);
            return {
                update() {},
                close() { record.closed = true; },
            };
        },
    };
    fork = createForkTurnUsage();
});

afterEach(() => {
    fork?.dispose();
    fork = null;
    for (const [name, descriptor] of restored) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
    }
    dom.close();
});

describe('the native turn usage pill', () => {
    test('shows the pill only for a turn with usage', () => {
        fork?.sync({ turn: usageTurn, leading: true }, context());
        expect(fork?.node?.querySelector('[data-turn-usage]')?.textContent).toBe('Usage 2.1K tok');
        expect(fork?.node?.getAttribute('data-fact-priority')).toBe('2');
        expect(fork?.node?.textContent).toContain('·');
        expect(button().getAttribute('aria-label')).toBeNull();

        fork?.sync({ turn: noUsageTurn, leading: true }, context());
        expect(fork?.node).toBeNull();
    });

    test('drops the separator when nothing precedes the pill', () => {
        fork?.sync({ turn: usageTurn, leading: false }, context());
        expect(fork?.node?.textContent).toBe('Usage 2.1K tok');
    });

    test('a mouse opens the card and leaving closes it', () => {
        fork?.sync({ turn: usageTurn, leading: true }, context());
        button().dispatchEvent(pointer('pointerenter', 'mouse'));
        expect(openCount()).toBe(1);
        expect(opened[0].anchor).toBe(button());

        button().dispatchEvent(pointer('pointerleave', 'mouse'));
        expect(opened[0].closed).toBe(true);
    });

    test('focus opens the card and a mouse blur closes it', () => {
        fork?.sync({ turn: usageTurn, leading: true }, context());
        button().dispatchEvent(pointer('pointerdown', 'mouse'));
        button().dispatchEvent(new Event('focus'));
        expect(openCount()).toBe(1);
        button().dispatchEvent(new Event('blur'));
        expect(opened[0].closed).toBe(true);
    });

    test('a touch tap opens the sheet and the button blurring does not close it', () => {
        fork?.sync({ turn: usageTurn, leading: true }, context());
        button().dispatchEvent(pointer('pointerdown', 'touch'));
        button().dispatchEvent(new Event('click'));
        expect(openCount()).toBe(1);

        button().dispatchEvent(new Event('blur'));
        button().dispatchEvent(pointer('pointerleave', 'touch'));
        expect(opened[0].closed).toBe(false);
    });

    test('pressing the pill does not start a message selection', () => {
        fork?.sync({ turn: usageTurn, leading: true }, context());
        const parent = document.createElement('div');
        parent.append(fork!.node!);
        let bubbled = false;
        parent.addEventListener('pointerdown', () => { bubbled = true; });
        button().dispatchEvent(pointer('pointerdown', 'mouse'));
        expect(bubbled).toBe(false);
    });

    test('dispose closes an open overlay and stops opening', () => {
        fork?.sync({ turn: usageTurn, leading: true }, context());
        const pill = button();
        pill.dispatchEvent(pointer('pointerenter', 'mouse'));
        const openedBefore = openCount();
        fork?.dispose();
        expect(opened[0].closed).toBe(true);

        pill.dispatchEvent(pointer('pointerenter', 'mouse'));
        expect(openCount()).toBe(openedBefore);
        expect(fork?.node).toBeNull();
    });
});
