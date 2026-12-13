# Turn Token Usage in the Assistant Footer — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** After a turn ends, the assistant footer shows the turn's total token usage before the duration, and hovering, focusing, or tapping it opens a breakdown card.

**Architecture:** A fork-owned module under `components/chat/fork/turn-usage/` aggregates the turn's assistant messages into one `TurnUsage`. `buildTurnMessageState` attaches it to `TurnGroupingContext`, so the native transcript and the React parity oracle read the same value. Each renderer draws the same native-DOM pill; the card is a React overlay mounted on demand through the existing overlay sink, never an idle island.

**Tech Stack:** React 19, TypeScript, Tailwind tokens, Base UI tooltip, happy-dom for DOM tests, Bun test runner, OpenCode message types.

**Spec:** `docs/superpowers/specs/2026-12-13-turn-token-usage-design.md`

## Global Constraints

- Do not run git or GitHub commands unless the user explicitly asks. The plan has no commit steps: leave every change in the working tree.
- Do not modify `../opencode`, add dependencies, or touch `changelog/`.
- Fork layering (`fork-layering` skill): the feature lives in fork-owned files. An upstream-owned file (`packages/ui/src/components/chat/lib/turns/types.ts`, `timeline/turnMessageRows.ts`, `engine/native/assistant/assistantFacts.tsx`, `engine/native/assistant/assistantMessage.tsx`, `message/body/AssistantTurnFooter.tsx`) may gain only an import plus the one call or render named in its task. Every such file is recorded in `.agents/skills/fork-layering/references/upstream-deltas.md` in Task 8.
- All copy goes through the fork i18n fragment `packages/ui/src/lib/i18n/messages/fork-ui.i18n.ts`. No new keys in upstream locale files. Real translations in all 17 locales; no English placeholders.
- The pill text uses `formatTelemetryTokens` (compact: `28.8M`) from `@/components/chat/work-status/telemetry`. Card values use locale-aware grouping. `tok` and `tok/s` stay literal units, as in the existing telemetry section.
- The aggregate covers the current session's turn only, sums every assistant step that reports tokens, and counts cache reads in the total. A step without tokens is skipped, never treated as zero-and-erasing.
- Tests run through the isolated runner: `node scripts/run-isolated-tests.mjs <dir>`. Known baselines on this tree: `packages/ui` type-check has 21 pre-existing errors; `packages/ui/src/lib/i18n` has 4 pre-existing test failures (`first-party-integrations`, `reference-picker`, `source-board`, `workbench-terms`). Do not fix those here and do not count them as this change's failures.
- Behavioral verify (`bun run verify`) cannot start its stand on this machine (opencode exit / memory gate). Add the verify scenario in Task 7 as the written spec, run it only if the stand actually starts, and record the evidence honestly otherwise; acceptance here is the bun test suites plus `bun run check:changed -- --base main`.

## Review Focus

1. **A step that reports no tokens** inside a turn that does report some: the total must be the sum of the reporting steps, with no reset to zero and no double count. Tested in Task 1.
2. **A turn that ends in an error** (footer exists, duration does not): the pill must still render and end the facts row. Tested in Task 4.
3. **Touch tap on the pill**: the sheet must stay open; the button's blur must not close it. Tested in Task 5.
4. **A narrow footer**: the pill carries `data-fact-priority="2"` so `fitFacts` hides it after effort and agent, and it never overlaps the model name. The attribute is pinned by the Task 3 render test; the layout itself is checked in the Task 7 running-app step.
5. **Locales**: grouping and decimal separators follow the locale, and rows the design hides (zero cache write, zero reasoning, missing provider) never render as `NaN` or `0`. Tested in Tasks 1 and 3.

---

## File Structure

| File | Responsibility |
|---|---|
| `packages/ui/src/components/chat/fork/turn-usage/turnUsage.ts` | `TurnUsage` type, aggregation from messages, formatting, card row model, shared classes |
| `packages/ui/src/components/chat/fork/turn-usage/turnUsage.test.ts` | Aggregation and formatting unit tests |
| `packages/ui/src/components/chat/fork/turn-usage/TurnUsagePanel.tsx` | React pill, card header, rows, overlay card, mobile sheet |
| `packages/ui/src/components/chat/fork/turn-usage/TurnUsagePanel.test.tsx` | Server-render tests for pill and card |
| `packages/ui/src/components/chat/fork/turn-usage/nativeTurnUsage.ts` | Native pill element, listeners, overlay open/close |
| `packages/ui/src/components/chat/fork/turn-usage/nativeTurnUsage.test.ts` | happy-dom tests for the native pill |
| `packages/ui/src/components/chat/fork/turn-usage/DOCUMENTATION.md` | Ownership, invariants, decisions |
| `packages/ui/src/lib/i18n/messages/fork-ui.i18n.ts` | Four new keys × 17 locales (Task 2) |
| `packages/ui/src/components/chat/lib/turns/types.ts` | Optional `turnUsage` on `TurnGroupingContext` (one type-only import) |
| `packages/ui/src/components/chat/timeline/turnMessageRows.ts` | One `readTurnUsage` call in `groupingBase` |
| `packages/ui/src/components/chat/message/body/AssistantTurnFooter.tsx` | One render of `TurnUsagePill` before the duration |
| `packages/ui/src/components/chat/message/body/AssistantTurnFooter.test.tsx` | Footer render test for the pill |
| `packages/ui/src/components/chat/engine/native/assistant/assistantFacts.tsx` | One factory call, one sync, one dispose |
| `packages/ui/src/components/chat/engine/native/assistant/assistantMessage.tsx` | Pass `turn` into `facts.update` |
| `packages/ui/src/components/chat/engine/native/assistant/assistantMessage.parity.test.tsx` | One fixture field and one parity case |
| `scripts/verify/zones/chat.json` | Usage scenario on the `footer` feature, plus the fork dir in its `sources` |
| `scripts/verify/vocabulary.json` | `chat.footerUsage`, `chat.footerUsageCard` |

---

### Task 1: Aggregate a turn's token usage

**Files:**
- Create: `packages/ui/src/components/chat/fork/turn-usage/turnUsage.ts`
- Test: `packages/ui/src/components/chat/fork/turn-usage/turnUsage.test.ts`

**Interfaces:**
- Consumes: `computeCacheHitRate` from `@/stores/utils/tokenUtils`; `formatTelemetryTokens` from `@/components/chat/work-status/telemetry` (re-exported, not reimplemented).
- Produces:
  ```ts
  export type TurnUsage = {
    input: number; output: number; reasoning: number;
    cacheRead: number; cacheWrite: number; total: number;
    cacheHitPercent: number | null;
    providerID: string | null; modelID: string | null;
  };
  export type TurnUsageTokens = {
    input?: number; output?: number; reasoning?: number;
    cache?: { read?: number; write?: number };
  };
  export type TurnUsageStep = { info: { tokens?: TurnUsageTokens; providerID?: string; modelID?: string } };
  export const readTurnUsage: (steps: readonly TurnUsageStep[]) => TurnUsage | null;
  export const formatTokenCount: (value: number, locale: string) => string;
  export const formatPercent: (value: number, locale: string) => string;
  export const TURN_USAGE_PILL_CLASS: string;
  export const TURN_USAGE_ICON_CLASS: string;
  export const TURN_USAGE_CARD_CLASS: string;
  ```

- [ ] **Step 1: Write the failing test**

Create `turnUsage.test.ts` with the spec's cases:

```ts
import { describe, expect, test } from 'bun:test';
import { formatPercent, formatTokenCount, readTurnUsage } from './turnUsage';

const step = (tokens: unknown, providerID = 'magpie', modelID = 'opencode-go/deepseek-v4.1-flash') => ({
  info: { tokens, providerID, modelID } as never,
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
    const usage = readTurnUsage([step({ input: 20, output: 5, reasoning: 0, cache: { read: 0, write: 0 } })]);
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
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node scripts/run-isolated-tests.mjs packages/ui/src/components/chat/fork/turn-usage`
Expected: FAIL — `./turnUsage` cannot be resolved.

- [ ] **Step 3: Implement `readTurnUsage` and the formatting helpers**

A step "reports tokens" when `tokens` exists and its five fields sum above zero (reuse `sumTokenBreakdown`). Accumulate the five fields, then `computeCacheHitRate({ input, cache: { read: cacheRead, write: cacheWrite } })`; store `hit.hasInput ? hit.percent : null`. The provider and model come from the last reporting step. Return `null` when no step reported. The three class constants are the strings both renderers share:

```ts
export const TURN_USAGE_PILL_CLASS = 'inline-flex shrink-0 items-center gap-1 rounded-md border border-edge-muted px-1.5 py-px tabular-nums text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring';
export const TURN_USAGE_ICON_CLASS = 'h-3.5 w-3.5 shrink-0';
export const TURN_USAGE_CARD_CLASS = 'min-w-[15rem] max-w-[20rem] p-3 text-start';
```

`formatPercent` rounds to one decimal first (`Math.round(value * 10) / 10`) and renders with `toLocaleString(locale, { maximumFractionDigits: 1 })`, so 99.96 reads `100`.

- [ ] **Step 4: Run it to verify it passes**

Run: `node scripts/run-isolated-tests.mjs packages/ui/src/components/chat/fork/turn-usage`
Expected: PASS, 0 failures.

---

### Task 2: Add the four fork i18n keys

**Files:**
- Modify: `packages/ui/src/lib/i18n/messages/fork-ui.i18n.ts` (17 locale blocks)
- Test: `packages/ui/src/lib/i18n/messages.test.ts` (existing parity tests)

**Interfaces:**
- Produces: `I18nKey` gains `chat.turnUsage.pill` (with `{tokens}`), `chat.turnUsage.title`, `chat.turnUsage.providerModel`, `chat.turnUsage.uncachedInput`. `I18nKey` is `keyof typeof dict` in `en.ts`, and the `en` dict spreads `forkUiI18n['en']`, so adding the English keys widens the union automatically and every other locale's `Record<I18nKey, string>` stops type-checking until it has them.

- [ ] **Step 1: Add the keys to the `en` block only**

Add these four entries as the last keys of the `'en'` object (line 2):

```ts
'chat.turnUsage.pill': 'Usage {tokens} tok',
'chat.turnUsage.title': 'Turn usage',
'chat.turnUsage.providerModel': 'Provider / model',
'chat.turnUsage.uncachedInput': 'Uncached input',
```

- [ ] **Step 2: Run the parity test to verify it fails**

Run: `node scripts/run-isolated-tests.mjs packages/ui/src/lib/i18n`
Expected: FAIL in `all locales stay in key parity with english` — the 16 other dictionaries no longer share the English key set. (Ignore the four baseline failures listed in Global Constraints.)

- [ ] **Step 3: Add the translated keys to the other 16 blocks**

Use exactly these values, as the last entries of each locale object:

| Locale | `pill` | `title` | `providerModel` | `uncachedInput` |
|---|---|---|---|---|
| `de` | `Nutzung {tokens} tok` | `Nutzung dieser Runde` | `Anbieter / Modell` | `Ungecachte Eingabe` |
| `fr` | `Utilisation {tokens} tok` | `Utilisation du tour` | `Fournisseur / modèle` | `Entrée non mise en cache` |
| `nl` | `Gebruik {tokens} tok` | `Gebruik van deze beurt` | `Aanbieder / model` | `Niet-gecachte invoer` |
| `zh-CN` | `用量 {tokens} tok` | `本轮用量` | `提供方 / 模型` | `未缓存输入` |
| `zh-TW` | `用量 {tokens} tok` | `本輪用量` | `提供方 / 模型` | `未快取輸入` |
| `uk` | `Використання {tokens} tok` | `Використання ходу` | `Постачальник / модель` | `Вхід без кешу` |
| `es` | `Uso {tokens} tok` | `Uso del turno` | `Proveedor / modelo` | `Entrada sin caché` |
| `pt-BR` | `Uso {tokens} tok` | `Uso do turno` | `Provedor / modelo` | `Entrada não armazenada em cache` |
| `ko` | `사용량 {tokens} tok` | `이번 턴 사용량` | `제공자 / 모델` | `캐시되지 않은 입력` |
| `pl` | `Użycie {tokens} tok` | `Użycie tej tury` | `Dostawca / model` | `Wejście bez pamięci podręcznej` |
| `ja` | `使用量 {tokens} tok` | `このターンの使用量` | `プロバイダー / モデル` | `キャッシュされていない入力` |
| `tr` | `Kullanım {tokens} tok` | `Tur kullanımı` | `Sağlayıcı / model` | `Önbelleğe alınmamış giriş` |
| `ar` | `الاستخدام {tokens} tok` | `استخدام الجولة` | `المزوّد / النموذج` | `إدخال غير مخزّن مؤقتًا` |
| `he` | `שימוש {tokens} tok` | `שימוש בסבב` | `ספק / מודל` | `קלט ללא מטמון` |
| `it` | `Utilizzo {tokens} tok` | `Utilizzo del turno` | `Provider / modello` | `Input non in cache` |
| `gl` | `Uso {tokens} tok` | `Uso da quenda` | `Provedor / modelo` | `Entrada sen caché` |

- [ ] **Step 4: Run the parity test to verify it passes**

Run: `node scripts/run-isolated-tests.mjs packages/ui/src/lib/i18n`
Expected: the parity test passes; only the four baseline failures remain.

---

### Task 3: The React pill, card, rows, and sheet

**Files:**
- Create: `packages/ui/src/components/chat/fork/turn-usage/TurnUsagePanel.tsx`
- Test: `packages/ui/src/components/chat/fork/turn-usage/TurnUsagePanel.test.tsx`

**Interfaces:**
- Consumes: `TurnUsage`, `formatPercent`, `formatTokenCount`, the three class constants from Task 1; the Task 2 keys; `contextSidebar.tokens.cacheHit|cacheRead|cacheWrite|output|reasoning`; `formatTelemetryTokens`; `Icon`; `Tooltip`, `TooltipContent`; `MobileOverlayPanel`.
- Produces:
  ```ts
  export const turnUsageRows: (usage: TurnUsage, t: (key: I18nKey, params?: I18nParams) => string, locale: string) =>
    { key: string; label: string; value: string; title?: string }[];
  export function TurnUsageHeader({ usage }: { usage: TurnUsage }): React.ReactElement;
  export function TurnUsageRows({ usage }: { usage: TurnUsage }): React.ReactElement;
  export function TurnUsageCard({ usage }: { usage: TurnUsage }): React.ReactElement;
  export function TurnUsagePill({ usage, leading }: { usage: TurnUsage; leading: boolean }): React.ReactElement;
  export function TurnUsageTooltip({ anchor, usage, onClose }: { anchor: HTMLElement | null; usage: TurnUsage; onClose: () => void }): React.ReactElement;
  export function TurnUsageSheet({ usage, onClose }: { usage: TurnUsage; onClose: () => void }): React.ReactElement;
  ```
  `turnUsageRows` order: provider/model (only when both ids exist, `title` = full `provider/model`), cache hit (only when not null), uncached input, cache read, cache write (only above zero), output, reasoning (only above zero). Values: `${formatTokenCount(value, locale)} tok`; cache hit `formatPercent`. Labels come from the keys above (`chat.turnUsage.providerModel`/`uncachedInput`; the rest from `contextSidebar.tokens.*`). The header is `chat.turnUsage.title` on the start side and `${formatTokenCount(total, locale)} tok` on the end side.

- [ ] **Step 1: Write the failing test**

Create `TurnUsagePanel.test.tsx` with `renderToStaticMarkup` (the pattern of `MessageBody.reasoning.test.tsx`, wrapped in `<I18nProvider>`). Cover:

```ts
const usage: TurnUsage = { input: 150, output: 65, reasoning: 0, cacheRead: 1850, cacheWrite: 0, total: 2065, cacheHitPercent: 92.5, providerID: 'magpie', modelID: 'opencode-go/deepseek-v4.1-flash' };

test('the pill shows the compact total and yields the facts row last', () => {
  const html = renderToStaticMarkup(<I18nProvider><TurnUsagePill usage={usage} leading /></I18nProvider>);
  expect(html).toContain('data-turn-usage');
  expect(html).toContain('data-fact-priority="2"');
  expect(html).toContain('Usage 2.1K tok');
});

test('the card lists the breakdown in order and drops the rows that are empty', () => {
  const html = renderToStaticMarkup(<I18nProvider><TurnUsageCard usage={usage} /></I18nProvider>);
  const order = ['Turn usage', '2,065 tok', 'Provider / model', 'magpie/opencode-go/deepseek-v4.1-flash', 'Cache hit', '92.5%', 'Uncached input', '150 tok', 'Cache read', '1,850 tok', 'Output', '65 tok'].map((part) => html.indexOf(part));
  expect(order.every((index) => index >= 0)).toBe(true);
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(html).not.toContain('Cache write');
  expect(html).not.toContain('Reasoning');
});
```

Also assert a null `cacheHitPercent` and null ids drop their rows, and that `reasoning: 4096` adds a `Reasoning` row with `4,096 tok`.

- [ ] **Step 2: Run it to verify it fails**

Run: `node scripts/run-isolated-tests.mjs packages/ui/src/components/chat/fork/turn-usage`
Expected: FAIL — `./TurnUsagePanel` cannot be resolved.

- [ ] **Step 3: Implement the panel components**

- `TurnUsagePill` renders a `<span data-fact-priority="2" className="message-footer__fact inline-flex items-center gap-1">` holding, when `leading`, the footer separator `<span className="opacity-60" aria-hidden>·</span>`, then the button:

  ```tsx
  <button ref={setAnchor} type="button" data-turn-usage="" aria-haspopup="dialog"
    aria-label={t('chat.turnUsage.title')} className={TURN_USAGE_PILL_CLASS}
    onPointerDown={(event) => event.stopPropagation()}
    onPointerEnter={() => setOpen(true)} onPointerLeave={() => setOpen(false)}
    onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}>
    <Icon name="database-2" className={TURN_USAGE_ICON_CLASS} />
    <span>{t('chat.turnUsage.pill', { tokens: formatTelemetryTokens(usage.total) })}</span>
  </button>
  ```

  Keep `open` state local; render the card only while `open && anchor`, as `<Tooltip open onOpenChange={(next) => { if (!next) setOpen(false); }}><TooltipContent anchor={anchor} side="top" sideOffset={6} surface="card" className="p-0"><TurnUsageCard usage={usage} /></TooltipContent></Tooltip>`. This mirrors `HoverTooltip` in `components/ui/row-tooltip.tsx`; do not use `TooltipTrigger`, whose injected attributes would differ from the native pill.
- `TurnUsageCard` is a `<div data-turn-usage-card="" className={TURN_USAGE_CARD_CLASS}>` (the verify selector in Task 7) stacking the header (a flex row, title `typography-meta text-muted-foreground`, total `tabular-nums`) above a two-column grid of rows (`grid grid-cols-[auto_1fr] gap-x-4 gap-y-1`, label muted, value `text-end tabular-nums`; the provider/model value gets `truncate` and `title`). The attribute goes on this plain `div`, not on `TooltipContent`, whose props do not accept arbitrary `data-*`.
- `TurnUsageTooltip` renders the same anchored `Tooltip`/`TooltipContent` with `open` always true and `onOpenChange={(next) => { if (!next) onClose(); }}`; the native handle unmounts it to close. The `TooltipContent` uses `side="top"`, `sideOffset={6}`, `surface="card"`, and `className="p-0"` so the card supplies its own padding.
- `TurnUsageSheet` renders `<MobileOverlayPanel open onClose={onClose} title={t('chat.turnUsage.title')} subheader={<TurnUsageHeader usage={usage} />}><TurnUsageRows usage={usage} /></MobileOverlayPanel>`.
- `TurnUsagePill` must not render the dot when `leading` is false, and all three consumers share `TURN_USAGE_CARD_CLASS`.

- [ ] **Step 4: Run it to verify it passes**

Run: `node scripts/run-isolated-tests.mjs packages/ui/src/components/chat/fork/turn-usage`
Expected: PASS for both test files in that directory.

---

### Task 4: Carry the usage on the turn context and render it in the React footer

**Files:**
- Modify: `packages/ui/src/components/chat/lib/turns/types.ts` (`TurnGroupingContext`, after `isWorking`)
- Modify: `packages/ui/src/components/chat/timeline/turnMessageRows.ts:23-29` and `:73-79`
- Modify: `packages/ui/src/components/chat/message/body/AssistantTurnFooter.tsx` (between the agent fact and the duration fact)
- Test: `packages/ui/src/components/chat/message/body/AssistantTurnFooter.test.tsx`

**Interfaces:**
- Consumes: `readTurnUsage` (Task 1), `TurnUsagePill` (Task 3).
- Produces: `TurnGroupingContext.turnUsage?: TurnUsage` — the single field both renderers read.

- [ ] **Step 1: Write the failing tests**

New `AssistantTurnFooter.test.tsx`, rendering with `renderToStaticMarkup` inside `<I18nProvider>` and a props object that mirrors the existing call site (ref `{ current: null }`, model `'Fixture stream, seeding speed'`, agent `'build'`, duration `'2m 58s'`), with `const usage: TurnUsage = { input: 150, output: 65, reasoning: 0, cacheRead: 1850, cacheWrite: 0, total: 2065, cacheHitPercent: 92.5, providerID: 'magpie', modelID: 'opencode-go/deepseek-v4.1-flash' };`. Cover:

```ts
const base: TurnGroupingContext = { turnId: 'turn', isFirstAssistantInTurn: true, isLastAssistantInTurn: true, isLatestTurn: true, isWorking: false, hasTools: false, hasReasoning: false };
const render = (footerProps: React.ComponentProps<typeof AssistantTurnFooter>) =>
  renderToStaticMarkup(<I18nProvider><AssistantTurnFooter {...footerProps} /></I18nProvider>);

test('the pill sits between the agent and the duration', () => {
  const html = render(<AssistantTurnFooter {...props} turnGroupingContext={{ ...base, turnUsage: usage }} />);
  expect(html).toContain('data-turn-usage');
  expect(html.indexOf('data-turn-usage')).toBeLessThan(html.indexOf('2m 58s'));
  expect(html.indexOf('data-turn-usage')).toBeGreaterThan(html.indexOf('build'));
});

test('an error turn with no duration still shows the pill last', () => {
  const html = render(<AssistantTurnFooter {...props} turnDurationText={undefined} turnGroupingContext={{ ...base, turnUsage: usage }} />);
  expect(html).toContain('data-turn-usage');
});

test('a turn without usage shows no pill', () => {
  expect(render(<AssistantTurnFooter {...props} turnGroupingContext={base} />)).not.toContain('data-turn-usage');
});
```

Also pin the state plumbing in the same file or a timeline test: `messageRowInputs` over a turn whose last assistant message reports tokens returns a `turnGroupingContext.turnUsage` whose `total` is the sum, and `undefined` when no message reports tokens.

- [ ] **Step 2: Run it to verify it fails**

Run: `node scripts/run-isolated-tests.mjs packages/ui/src/components/chat/message/body`
Expected: FAIL — no `data-turn-usage` in the output.

- [ ] **Step 3: Implement the seam**

- `types.ts`: `import type { TurnUsage } from '../../fork/turn-usage/turnUsage';` and add `turnUsage?: TurnUsage;` to `TurnGroupingContext`. No runtime import.
- `turnMessageRows.ts`: `import { readTurnUsage, type TurnUsage } from '../../fork/turn-usage/turnUsage';`, add `turnUsage: readTurnUsage(assistantMessages) ?? undefined,` to `groupingBase` (line 73), and add `turnUsage: TurnUsage | undefined;` to the `groupingBase` type at line 23. `messageRowInputs` already spreads `groupingBase` into the last assistant's context.
- `AssistantTurnFooter.tsx`: import `TurnUsagePill` from `../../fork/turn-usage/TurnUsagePanel` and render, between the agent block and the duration block:

  ```tsx
  {turnGroupingContext?.turnUsage ? (
    <TurnUsagePill usage={turnGroupingContext.turnUsage} leading={Boolean(footerModelName || footerAgentName)} />
  ) : null}
  ```

- [ ] **Step 4: Run it to verify it passes**

Run: `node scripts/run-isolated-tests.mjs packages/ui/src/components/chat/message/body` and `node scripts/run-isolated-tests.mjs packages/ui/src/components/chat/timeline`
Expected: PASS.

---

### Task 5: The native pill and its overlay

**Files:**
- Create: `packages/ui/src/components/chat/fork/turn-usage/nativeTurnUsage.ts`
- Test: `packages/ui/src/components/chat/fork/turn-usage/nativeTurnUsage.test.ts`
- Modify: `packages/ui/src/components/chat/engine/native/assistant/assistantFacts.tsx`
- Modify: `packages/ui/src/components/chat/engine/native/assistant/assistantMessage.tsx:219`

**Interfaces:**
- Consumes: `TurnGroupingContext` (type only) from `../../lib/turns/types`; `TurnUsagePill`'s siblings `TurnUsageTooltip` and `TurnUsageSheet`; `el`, `iconElement`, `syncText`, `syncChildren` from `../../engine/native/dom`; `OverlayHandle` from `../../engine/native/islandHub`; `NativeContext`; `TURN_USAGE_PILL_CLASS`, `TURN_USAGE_ICON_CLASS`; `formatTelemetryTokens`.
- Produces:
  ```ts
  export function createForkTurnUsage(): {
    sync(input: { turn: TurnGroupingContext | undefined; leading: boolean }, context: NativeContext): void;
    readonly node: HTMLElement | null;
    dispose(): void;
  };
  ```

- [ ] **Step 1: Write the failing test**

New `nativeTurnUsage.test.ts`, using the happy-dom pattern from `apps/MobileHeader.test.tsx` (its own `new Window()`, install `window`, `document`, `HTMLElement`, `Element`, `Event`, `IS_REACT_ACT_ENVIRONMENT`, restore in `afterEach`). Build a minimal native context `{ i18n: { t, locale: 'en' }, overlays } as unknown as NativeContext`, where `overlays` records `open(anchor, element)` calls and returns a handle whose `close` sets `closed = true`. Cover:

```ts
const usage: TurnUsage = { input: 150, output: 65, reasoning: 0, cacheRead: 1850, cacheWrite: 0, total: 2065, cacheHitPercent: 92.5, providerID: 'magpie', modelID: 'opencode-go/deepseek-v4.1-flash' };
const turn = { turnId: 't', isFirstAssistantInTurn: true, isLastAssistantInTurn: true, isLatestTurn: true, isWorking: false, hasTools: false, hasReasoning: false };
const usageTurn: TurnGroupingContext = { ...turn, turnUsage: usage };
const noUsageTurn: TurnGroupingContext = turn;

test('shows the pill only for a turn with usage', () => {
  fork.sync({ turn: usageTurn, leading: true }, context);
  expect(fork.node?.querySelector('[data-turn-usage]')?.textContent).toContain('Usage 2.1K tok');
  expect(fork.node?.getAttribute('data-fact-priority')).toBe('2');
  fork.sync({ turn: noUsageTurn, leading: true }, context);
  expect(fork.node).toBeNull();
});

test('a mouse opens the card and leaving closes it', () => { /* pointerenter mouse → open; pointerleave → close */ });

test('a touch tap opens the sheet, and the button blurring does not close it', () => {
  // pointerdown with pointerType 'touch', then click → overlays.open called with a sheet
  // then blur → the recorded handle.close was NOT called
});

test('pressing the pill does not start a message selection', () => {
  // a pointerdown listener on the parent must not fire
});

test('dispose closes an open overlay and stops opening', () => { /* ... */ });
```

happy-dom may not carry `pointerType` through constructed events; set it with `Object.assign(new dom.PointerEvent('pointerdown'), { pointerType: 'touch' })` when the constructor ignores it.

- [ ] **Step 2: Run it to verify it fails**

Run: `node scripts/run-isolated-tests.mjs packages/ui/src/components/chat/fork/turn-usage`
Expected: FAIL — `./nativeTurnUsage` cannot be resolved.

- [ ] **Step 3: Implement `createForkTurnUsage`**

- Build once: `fact = el('span', 'message-footer__fact inline-flex items-center gap-1', { 'data-fact-priority': '2' })`, a separator dot `el('span', 'opacity-60', { 'aria-hidden': 'true' })` whose text is `·`, `button = el('button', TURN_USAGE_PILL_CLASS, { type: 'button', 'data-turn-usage': '', 'aria-haspopup': 'dialog' })` with `iconElement('database-2', TURN_USAGE_ICON_CLASS)` and a text node. `sync` sets `aria-label` to `t('chat.turnUsage.title')`. Both renderers use `data-turn-usage=""` and `aria-haspopup="dialog"` exactly, so the parity comparison sees the same attributes.
- `sync` stores `latestTurn`, `latestContext`, and `leading`; when `turn?.turnUsage` is absent it clears `node`, closes the overlay, and returns. Otherwise it syncs the label `t('chat.turnUsage.pill', { tokens: formatTelemetryTokens(total) })`, `aria-label` `t('chat.turnUsage.title')`, and the dot's presence, then exposes the fact as `node`.
- One `AbortController` for every listener; `dispose` aborts it, closes the overlay, and drops the references.
- `pointerdown` records `lastPointerType` and calls `stopPropagation()`.
- `pointerenter` opens the card and `pointerleave` closes it only when `pointerType !== 'touch'`; `focus` opens it only when `lastPointerType !== 'touch'`; `blur` closes only an open card (never the sheet); `click` opens the sheet only when `lastPointerType === 'touch'`.
- Opening calls `latestContext.overlays?.open(button, <TurnUsageTooltip anchor={button} usage={usage} onClose={close} />)` for the card and `<TurnUsageSheet usage={usage} onClose={close} />` for the sheet; keep the returned handle and close it on every path that closes.
- `assistantFacts.tsx`: add `import { createForkTurnUsage } from '../../../fork/turn-usage/nativeTurnUsage';`, call `const forkUsage = createForkTurnUsage();` next to the other element constructions, and in `update` after the duration block:

  ```ts
  forkUsage.sync({ turn: info.turn, leading: Boolean(info.modelName || info.agentName) }, context);
  const nodes = [info.modelName ? model : null, info.agentName ? agent : null, forkUsage.node, info.duration ? duration : null];
  ```

  Extend `update`'s parameter type with `turn?: TurnGroupingContext;` (type-only import) and add `forkUsage.dispose();` to `dispose`.
- `assistantMessage.tsx:219`: add `turn` to the `facts.update` object.

- [ ] **Step 4: Run it to verify it passes**

Run: `node scripts/run-isolated-tests.mjs packages/ui/src/components/chat/fork/turn-usage`
Expected: PASS.

---

### Task 6: Pin the two renderers together

**Files:**
- Modify: `packages/ui/src/components/chat/engine/native/assistant/assistantMessage.parity.test.tsx`

**Interfaces:**
- Consumes: everything from Tasks 1-5.
- Produces: a parity case proving the native and React footers render the same markup for a turn with usage.

- [ ] **Step 1: Add the failing case**

Keep the shared `turn` fixture as it is so every existing case stays untouched, add the field only in the new case, and follow the file's async pattern (`compare` takes the input, not the drawn pair):

```tsx
test('the footer shows the usage pill in both renderers', async () => {
  const usage: TurnUsage = { input: 150, output: 65, reasoning: 0, cacheRead: 1850, cacheWrite: 0, total: 2065, cacheHitPercent: 92.5, providerID: 'magpie', modelID: 'opencode-go/deepseek-v4.1-flash' };
  await compare({ ...assistant(), turnGroupingContext: { ...turn, turnUsage: usage } });
});
```

`assistant(parts?, extra?)` builds the message; the turn context is overridden on the returned value.

- [ ] **Step 2: Run it to verify it fails**

Run: `node scripts/run-isolated-tests.mjs packages/ui/src/components/chat/engine/native/assistant`
Expected: FAIL — the two markup strings differ (the native footer has no pill yet, or the separator/attributes differ).

- [ ] **Step 3: Reconcile the markup**

Fix the divergence in the fork components, not by weakening the assertion: same separator placement, same icon, same class strings (both use the Task 1 constants), same text. If Base UI adds an attribute that the native pill cannot share, extend the file's existing tooltip-trigger normalization in `markup()` — that is the only sanctioned place to normalize.

- [ ] **Step 4: Run it to verify it passes**

Run: `node scripts/run-isolated-tests.mjs packages/ui/src/components/chat/engine/native/assistant`
Expected: PASS, including every pre-existing parity case.

---

### Task 7: Write the verify scenario, vocabulary, and check the running app

**Files:**
- Modify: `scripts/verify/zones/chat.json` (`footer` feature `sources` and a new scenario)
- Modify: `scripts/verify/vocabulary.json`

**Interfaces:**
- Consumes: `data-turn-usage` on the pill and `data-turn-usage-card` on the overlay card, both added in Tasks 3 and 5.

- [ ] **Step 1: Add the vocabulary entries**

```json
"chat.footerUsage": { "selector": "[data-message-footer] [data-turn-usage]", "means": "The turn's token total before the duration; hovering or focusing it opens the breakdown." },
"chat.footerUsageCard": { "selector": "[data-turn-usage-card]", "means": "The turn usage breakdown: total, provider and model, cache hit, uncached input, cache read, cache write, output, reasoning." }
```

- [ ] **Step 2: Add the scenario and the source**

In the `footer` feature, append `packages/ui/src/components/chat/fork/turn-usage/` to `sources`, and add a scenario:

```json
{
  "id": "usage",
  "kind": "path",
  "title": "The footer shows what the turn used and opens the breakdown",
  "steps": [
    { "do": "session.create", "as": "s", "title": "Chat footer usage" },
    { "do": "session.send", "session": "s", "prompt": "Bump TypeScript to 5.7 and fix whatever breaks." },
    { "do": "open", "session": "s" },
    { "do": "see", "on": "chat.footerUsage", "text": "tok" },
    { "do": "hover", "on": "chat.footerUsage" },
    { "do": "see", "on": "chat.footerUsageCard", "text": "Uncached input" }
  ]
}
```

- [ ] **Step 3: Run the checks available on this machine**

Run: `bun run check:changed -- --base main`
Expected: PASS. Then attempt `bun run verify -- --changed`; if the stand fails to start (the known local failure), record the failure text in the handoff and continue — do not claim the scenario passed.

- [ ] **Step 4: Look at it in the running app**

Start the dev instance (`bun run dev`), open a finished turn, and check: the pill reads one compact total and sits before the duration; hovering and tab-focusing open the card; Escape and an outside press close it; the card values match the session's message tokens; a narrow window hides the pill before the agent label; at a mobile viewport a tap opens the sheet and it stays open. If an already-running instance can be used, drive it with Playwright instead.

---

### Task 8: Document the fork module, record the seam, run the gate

**Files:**
- Create: `packages/ui/src/components/chat/fork/turn-usage/DOCUMENTATION.md`
- Modify: `packages/ui/src/components/chat/engine/native/assistant/DOCUMENTATION.md` (one line in its islands/facts decision list)
- Modify: `.agents/skills/fork-layering/references/upstream-deltas.md`
- Test: none; this task's proof is the two commands in Step 3.

- [ ] **Step 1: Write the fork module documentation**

State ownership (fork module, not upstream), the aggregate invariant (sum every reporting step, cache reads included, provider/model from the last reporting step), the visibility rule (last assistant message with a footer and `total > 0`), the overlay rule (card through the overlay sink on demand; sheet on touch; no idle island), and the i18n rule (keys live in `fork-ui.i18n.ts` only).

- [ ] **Step 2: Record the upstream deltas**

Add one line per touched upstream-owned file to `upstream-deltas.md`, using the inventory's existing dispositions: `types.ts` as a type contract, `turnMessageRows.ts` as an integration point, `assistantFacts.tsx` and `AssistantTurnFooter.tsx` as seamed, `assistantMessage.tsx` and the parity test as an integration point / tests. Each line names the fork module it reaches.

- [ ] **Step 3: Run the gates**

Run: `node scripts/fork-deltas.mjs --check`
Expected: PASS — every upstream-owned file this change grows is recorded.

Run: `bun run check:changed -- --base main`
Expected: PASS for lint and types, with only the documented baselines outstanding; the new tests pass.

---

## Self-Review

- Spec coverage: aggregate and formatting (Task 1), copy in 17 locales (Task 2), pill/card/rows/sheet (Task 3), turn wiring and React oracle (Task 4), native pill and overlays (Task 5), parity (Task 6), verify scenario and vocabulary (Task 7), docs, inventory, gates (Task 8). The spec's "running app" proof lives in Task 7 Step 4; the spec's cost and per-step non-goals need no task.
- Review Focus items map to tests: (1) Task 1 skip case, (2) Task 4 error-turn case, (3) Task 5 touch case, (4) Task 3 `data-fact-priority` assertion plus Task 7 layout check, (5) Task 1 locale formatting plus Task 3 hidden-row cases.
- Type consistency: `TurnUsage` and the three class constants are defined once in Task 1 and imported everywhere else; `readTurnUsage` keeps a structural parameter, so `ChatMessageEntry[]` passes and no runtime cycle forms with `types.ts`; `TurnUsagePill`'s `leading` matches the native `sync({ leading })`.
- Proportion: tasks carry signatures, assertions, and exact copy only; component bodies are left to the implementer.
