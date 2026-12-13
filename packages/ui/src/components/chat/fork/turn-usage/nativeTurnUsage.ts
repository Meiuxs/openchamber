import React from 'react';
import { el, iconElement, syncChildren, syncText } from '../../engine/native/dom';
import type { OverlayHandle, OverlaySink } from '../../engine/native/islandHub';
import type { I18nValue } from '../../engine/native/types';
import type { TurnGroupingContext } from '../../lib/turns/types';
import { formatTelemetryTokens } from '../../work-status/telemetry';
import { TurnUsageSheet, TurnUsageTooltip } from './TurnUsagePanel';
import { TURN_USAGE_ICON_CLASS, TURN_USAGE_PILL_CLASS, type TurnUsage } from './turnUsage';

export type TurnUsageNativeContext = {
    readonly i18n: Pick<I18nValue, 't'>;
    readonly overlays?: OverlaySink;
};

type ForkTurnUsage = {
    sync(input: { turn: TurnGroupingContext | undefined; leading: boolean }, context: TurnUsageNativeContext): void;
    readonly node: HTMLElement | null;
    dispose(): void;
};

type OpenKind = 'card' | 'sheet';

export function createForkTurnUsage(): ForkTurnUsage {
    const fact = el('span', 'message-footer__fact inline-flex items-center gap-1', { 'data-fact-priority': '2' });
    const separator = el('span', 'opacity-60', { 'aria-hidden': 'true' });
    separator.textContent = '·';
    const button = el('button', TURN_USAGE_PILL_CLASS, { type: 'button', 'data-turn-usage': '', 'aria-haspopup': 'dialog' });
    const label = el('span');
    button.append(iconElement('database-2', TURN_USAGE_ICON_CLASS), label);

    const abort = new AbortController();
    const { signal } = abort;
    let usage: TurnUsage | null = null;
    let context: TurnUsageNativeContext | null = null;
    let handle: OverlayHandle | null = null;
    let openKind: OpenKind | null = null;
    let lastPointerType = '';

    const close = () => {
        handle?.close();
        handle = null;
        openKind = null;
    };

    const open = (kind: OpenKind) => {
        if (!usage || !context?.overlays || openKind === kind) return;
        close();
        openKind = kind;
        handle = context.overlays.open(button, kind === 'card'
            ? React.createElement(TurnUsageTooltip, { anchor: button, usage, onClose: close })
            : React.createElement(TurnUsageSheet, { usage, onClose: close }));
    };

    button.addEventListener('pointerdown', (event) => {
        lastPointerType = event.pointerType;
        event.stopPropagation();
    }, { signal });
    button.addEventListener('pointerenter', (event) => {
        if (event.pointerType !== 'touch') open('card');
    }, { signal });
    button.addEventListener('pointerleave', (event) => {
        if (event.pointerType !== 'touch' && openKind === 'card') close();
    }, { signal });
    button.addEventListener('focus', () => {
        if (lastPointerType !== 'touch') open('card');
    }, { signal });
    button.addEventListener('blur', () => {
        if (openKind === 'card') close();
    }, { signal });
    button.addEventListener('click', () => {
        if (lastPointerType === 'touch') open('sheet');
    }, { signal });

    return {
        sync(input, nextContext) {
            context = nextContext;
            usage = input.turn?.turnUsage ?? null;
            if (!usage) {
                close();
                return;
            }
            const { t } = nextContext.i18n;
            syncText(label, t('chat.turnUsage.pill', { tokens: formatTelemetryTokens(usage.total) }));
            syncChildren(fact, input.leading ? [separator, button] : [button]);
        },
        get node() {
            return usage ? fact : null;
        },
        dispose() {
            abort.abort();
            close();
            usage = null;
            context = null;
        },
    };
}
