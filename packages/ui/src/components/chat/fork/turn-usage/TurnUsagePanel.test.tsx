import React from 'react';
import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nProvider } from '@/lib/i18n';
import { TurnUsageCard, TurnUsagePill } from './TurnUsagePanel';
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

const render = (node: React.ReactElement) => renderToStaticMarkup(<I18nProvider>{node}</I18nProvider>);

describe('the turn usage pill', () => {
    test('shows the compact total and yields the facts row last', () => {
        const html = render(<TurnUsagePill usage={usage} leading />);
        expect(html).toContain('data-turn-usage');
        expect(html).toContain('data-fact-priority="2"');
        expect(html).toContain('Usage 2.1K tok');
        expect(html).toContain('·');
    });

    test('omits the separator when nothing precedes it', () => {
        expect(render(<TurnUsagePill usage={usage} leading={false} />)).not.toContain('·');
    });

    test('names the button by the total a screen reader can read', () => {
        const html = render(<TurnUsagePill usage={usage} leading />);
        expect(html).not.toContain('aria-label');
    });
});

describe('the turn usage card', () => {
    test('lists the breakdown in order', () => {
        const html = render(<TurnUsageCard usage={usage} />);
        const order = [
            'Turn usage', '2,065 tok',
            'Provider / model', 'magpie/opencode-go/deepseek-v4.1-flash',
            'Cache hit', '92.5%',
            'Uncached input', '150 tok',
            'Cache read', '1,850 tok',
            'Output', '>65 tok<',
        ].map((part) => html.indexOf(part));
        expect(order.every((index) => index >= 0)).toBe(true);
        expect(order).toEqual([...order].sort((a, b) => a - b));
    });

    test('drops the rows a turn does not have', () => {
        const html = render(<TurnUsageCard usage={usage} />);
        expect(html).not.toContain('Cache write');
        expect(html).not.toContain('Reasoning');
    });

    test('shows cache write, reasoning and a whole percentage when they exist', () => {
        const html = render(<TurnUsageCard usage={{ ...usage, cacheWrite: 4096, reasoning: 1024, cacheHitPercent: 100 }} />);
        expect(html).toContain('Cache write');
        expect(html).toContain('4,096 tok');
        expect(html).toContain('Reasoning');
        expect(html).toContain('1,024 tok');
        expect(html).toContain('100%');
    });

    test('hides the provider row and the cache hit when the turn has neither', () => {
        const html = render(<TurnUsageCard usage={{ ...usage, providerID: null, modelID: null, cacheHitPercent: null }} />);
        expect(html).not.toContain('Provider / model');
        expect(html).not.toContain('Cache hit');
        expect(html).toContain('Uncached input');
    });
});
