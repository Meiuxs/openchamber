import { describe, expect, test } from 'bun:test';
import { formatPercent, formatTokenCount, readTurnUsage, type TurnUsageStep, type TurnUsageTokens } from './turnUsage';

const step = (tokens: TurnUsageTokens, providerID = 'magpie', modelID = 'opencode-go/deepseek-v4.1-flash'): TurnUsageStep => ({
  info: { tokens, providerID, modelID },
});

describe('readTurnUsage', () => {
  test('sums every step that reports tokens and skips the ones that do not', () => {
    const usage = readTurnUsage([
      step({ input: 100, output: 40, reasoning: 10, cache: { read: 900, write: 0 } }),
      step({ input: 50, output: 25, reasoning: 0, cache: { read: 950, write: 0 } }),
      { info: {} },
    ]);
    expect(usage).toMatchObject({
      input: 150, output: 65, reasoning: 10,
      cacheRead: 1850, cacheWrite: 0, total: 2075,
      providerID: 'magpie', modelID: 'opencode-go/deepseek-v4.1-flash',
    });
    expect(usage?.cacheHitPercent).toBeCloseTo(92.5);
  });

  test('names the model of the last step that reported tokens', () => {
    const usage = readTurnUsage([
      step({ input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } }, 'first', 'first/model'),
      step({ input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } }, 'second', 'second/model'),
      { info: {} },
    ]);
    expect(usage?.providerID).toBe('second');
    expect(usage?.modelID).toBe('second/model');
  });

  test('returns null when no step reports tokens', () => {
    expect(readTurnUsage([])).toBeNull();
    expect(readTurnUsage([{ info: {} }])).toBeNull();
    expect(readTurnUsage([step({ input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } })])).toBeNull();
  });

  test('leaves the cache hit empty when the cache denominator is zero', () => {
    const usage = readTurnUsage([step({ input: 0, output: 5, reasoning: 0, cache: { read: 0, write: 0 } })]);
    expect(usage?.cacheHitPercent).toBeNull();
  });
});

describe('formatting', () => {
  test('groups counts and keeps one decimal only when the percentage is not whole', () => {
    expect(formatTokenCount(28833912, 'en')).toBe('28,833,912');
    expect(formatTokenCount(28833912, 'de')).toBe('28.833.912');
    expect(formatPercent(99.4, 'en')).toBe('99.4');
    expect(formatPercent(100, 'en')).toBe('100');
    expect(formatPercent(99.96, 'en')).toBe('100');
  });
});
