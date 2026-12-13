# Turn token usage in the assistant footer

## Intent

After a turn ends, the assistant footer shows what the turn cost in tokens, next to
the existing duration. The compact number sits in the footer. A detail card shows the
breakdown from the request: total, provider/model, cache hit, uncached input, cache
read, output.

Why: long agentic turns hide how much context and billing volume they consume. The
existing footer answers "how long did it take" and "which model and agent ran". It
should also answer "how much did this turn use".

## Goals

- Show the compact total for the whole turn, summed across every assistant step.
- Open a detail card on hover, keyboard focus, and touch.
- Keep the footer readable when the width is tight.

## Non-goals

- Cost in money. The card shows tokens only.
- Per-step rows. The card aggregates the turn.
- A setting to turn the display off.
- Changes to the usage views, telemetry section, or context sidebar.

## Anti-goals

- A React root mounted in every footer. The native engine keeps idle rows island-free.
- A second source of truth for turn totals. The turn projection already owns turn-level
  state.
- A fork branch inside an upstream component. The feature lives in a fork module and the
  upstream files keep an import and a call.

## Limits

- The sum covers the current session's turn only. Work done in child and subagent sessions
  is billed separately and does not appear here. Compaction calls and retried attempts are
  outside the assistant messages of the turn for the same reason.
- The total is billing volume: every step's input includes the full context, and cache
  reads count. It is larger than the context size on screen.
- A turn that switches models mid-way shows the provider and model of the last step that
  reported tokens. The total still spans every step.
- The footer itself only exists for `stop` and error finishes. A length-cut turn has no
  footer, so it shows no usage. A turn the person stopped keeps its footer when it has
  text and the stop notice; it shows the usage of the steps that reported before the
  stop, and no duration.

## What the turn already knows

- Each assistant message carries `info.tokens` with `input`, `output`, `reasoning`,
  `cache.read`, `cache.write`, and `info.cost`.
- `TurnRecord.assistantMessages` holds every step of the turn.
- `buildTurnMessageState` in `lib/turns/turnMessageRows.ts` already assembles
  `TurnGroupingContext`, the per-turn data both renderers receive.
- The duration appears on the last assistant message of a turn when `finish === 'stop'`
  and `completedAt > userCreatedAt`.
- `computeCacheHitRate` and `formatTelemetryTokens` already exist.

## Approaches considered

1. Native pill plus an on-demand React overlay, chosen.
   The pill is native DOM in the footer facts. The aggregate is computed once per turn in
   `buildTurnMessageState` and carried on `TurnGroupingContext`. Hover or focus opens a
   React card through the existing overlay sink. The React footer renders the same pill
   for the parity oracle. Cost: types, two renderers, i18n, parity fixtures. Benefit: no
   idle island, one card at a time, matches the engine's performance rules.

2. A React island in every footer.
   One component handles the pill and the card in both renderers. Cost: one React root per
   assistant message in a long transcript, against the engine's no-idle-island rule.

3. A text-only tooltip.
   The native pill carries `data-row-tooltip` with a one-line summary. Smallest change,
   but the breakdown card cannot exist. Rejected.

## Design

### Data

Add a fork module `packages/ui/src/components/chat/fork/turn-usage/` with a pure helper
that turns `assistantMessages` into:

```ts
type TurnUsage = {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  cacheHitPercent: number | null;
  providerID: string | null;
  modelID: string | null;
};
```

- Sum each field over assistant messages that report tokens. A step with no tokens is
  skipped; it does not erase the steps that reported.
- `total` is the sum of the five token fields. Cache reads count, because they are the
  billing volume the request is about.
- `cacheHitPercent` comes from `computeCacheHitRate` over the summed input and cache
  fields. It is null when the denominator is zero.
- Provider and model come from the last assistant message that reported tokens.

`TurnGroupingContext` gains an optional `turnUsage`. `buildTurnMessageState` fills it with
one call to the fork helper. The React and native footers read the same field.

### When it shows

The pill belongs to the turn's last assistant message, the one that owns the footer. It
shows when the footer exists and `turnUsage.total > 0`. It does not depend on
`finish === 'stop'`: the footer already appears for error turns, and those turns consumed
tokens too. When the duration is present the pill sits before it; on an error turn it ends
the facts row.

Token updates replace the assistant message object, so the turn projection rebuilds the
state and the aggregate cannot go stale. A turn without token data shows nothing.

### Folder markup

The footer facts row becomes:

```
DeepSeek V4.1 Flash / default · orchestrator · [用量 28.8M tok] · 2m 58s
```

The pill is a native `<button type="button" data-turn-usage>` with the existing footer meta
typography, a `database-2` icon, a muted border and a small radius. It carries
`data-fact-priority="2"` so `fitFacts` hides it after effort and agent when the model name
needs the width. The duration keeps its current behavior. When the duration is absent, the
pill is the last fact.

Text: `t('chat.turnUsage.pill', { tokens: formatTelemetryTokens(total) })`, for example
"Usage 28.8M tok".

### Detail card

Desktop: hovering the pill, or focusing it from the keyboard, opens an anchored card above
it. The card uses the existing overlay sink (`NativeContext.overlays.open`) and renders a
read-only `Tooltip` / `TooltipContent` anchored to the pill. Pointer leave, blur, outside
press, or Escape closes it. The native handle closes its own card when the row is disposed
and aborts its listeners there. The pill stops `pointerdown` propagation, as the footer
action buttons do, so pressing it does not start a message selection.

Touch: tapping the pill opens the same rows in `MobileOverlayPanel`, matching the app's
mobile action sheets. Listeners branch on `pointerType`: a mouse or pen pointer uses
enter/leave; a touch pointer uses click.

Card content, in order:

```
本轮用量          28,833,912 tok
提供方 / 模型     magpie/opencode-go/deepseek-v4.1-flash
缓存命中          99.4%
未缓存输入        180,581 tok
缓存读取          28,574,976 tok
缓存写入          12,345 tok        (only when above zero)
输出              78,355 tok
推理              4,096 tok         (only when above zero)
```

The total uses locale-aware integer grouping. Row values use the same grouping. The cache
hit percentage keeps one decimal only when it is not a whole number, so 99.4% and 100%
both read naturally. A missing provider/model hides that row; a missing cache-hit
percentage hides its row. The provider/model value truncates with a title attribute.

### Text

New fork keys in `packages/ui/src/lib/i18n/messages/fork-ui.i18n.ts`, in every locale the
fragment already carries:

- `chat.turnUsage.pill`
- `chat.turnUsage.title`
- `chat.turnUsage.providerModel`
- `chat.turnUsage.uncachedInput`

The other row labels reuse `contextSidebar.tokens.cacheHit`, `cacheRead`, `cacheWrite`,
`output`, and `reasoning`. No keys go into the upstream locale files.

### Fork seam

Fork-owned:

- `components/chat/fork/turn-usage/turnUsage.ts`: types, aggregation, formatting.
- `components/chat/fork/turn-usage/nativeTurnUsage.ts`: pill element, listeners, overlay.
- `components/chat/fork/turn-usage/TurnUsagePanel.tsx`: card and the React footer pill.
- `components/chat/fork/turn-usage/turnUsage.test.ts`: aggregation cases.
- `components/chat/fork/turn-usage/DOCUMENTATION.md`: ownership, invariants, decisions.
- `lib/i18n/messages/fork-ui.i18n.ts`: the four new keys in every locale.

Upstream files get one import and one call or render each:

- `lib/turns/types.ts`: optional `turnUsage` field on `TurnGroupingContext`, typed by one
  type-only import from the fork module. The fork helper takes a structural
  `{ info: { tokens?: ... } }[]`, so no type cycle back into `types.ts`.
- `lib/turns/turnMessageRows.ts`: one helper call in `groupingBase`.
- `engine/native/assistant/assistantFacts.tsx`: one factory call, one `sync` call in
  `update`, one `dispose` call; the update input carries the turn.
- `engine/native/assistant/assistantMessage.tsx`: pass the turn to `facts.update`.
- `message/body/AssistantTurnFooter.tsx`: render the fork pill before the duration.
- `engine/native/assistant/assistantMessage.parity.test.tsx`: fixture and one case with
  turn usage. Tests are cheap to merge.

Record these files in `.agents/skills/fork-layering/references/upstream-deltas.md`, and
run `node scripts/fork-deltas.mjs --check` with `bun run check:changed`.

## Proof

- Unit test: a turn with three steps, one without tokens, sums the fields, computes the
  cache hit, and skips the incomplete step.
- Parity test: native and React footers render the same pill for the same turn usage.
- Verify scenario: add one to the existing `footer` feature in
  `scripts/verify/zones/chat.json`. It sends the fixture prompt, sees the pill with `tok`,
  hovers it and sees the card. Add `chat.footerUsage` and `chat.footerUsageCard` to
  `scripts/verify/vocabulary.json`, and add `components/chat/fork/turn-usage/` to the
  footer feature's `sources` so `bun run verify -- --changed` selects it.
- Running app: one real turn in the shared UI dev instance, hover and focus the pill, and
  check the card values against the message tokens. Repeat at the mobile viewport for the
  sheet.
- Handoff gate: `bun run check:changed`, with `bun run verify -- --changed` green for the
  footer scenario. Record the upstream deltas and run `node scripts/fork-deltas.mjs
  --check`.

## Left to the builder

- Exact classes for the pill and card, following nearby footer and tooltip styles.
- Whether the card opens on pointer enter with a short delay, to avoid flicker while
  moving across the footer.
- The precise `aria-label` and role wiring for the native button.
