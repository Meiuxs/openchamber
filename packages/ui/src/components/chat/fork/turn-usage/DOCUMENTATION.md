# Fork turn usage

## Ownership

This module owns the token-usage fact of an assistant turn: the aggregate carried on
`TurnGroupingContext.turnUsage`, the compact pill both renderers draw, and the breakdown
card and mobile sheet shown from it. The turn projection (`lib/turns`), the message
bodies, and the native footer own everything around it: when a footer exists, what the
duration reads, and how the facts row fits.

`turnUsage.ts` is the pure part: aggregation, formatting, class strings, row order.
`TurnUsagePanel.tsx` is the React part: pill, card, rows, overlay card, sheet, shared by
the React footer and by the native overlay. `nativeTurnUsage.ts` is the native DOM part:
the pill element, its listeners, and the overlay handle.

## Invariants

- The aggregate sums every assistant message of the turn that reports tokens. A step
  without tokens is skipped, never treated as zero-and-erasing. `total` counts cache
  reads and cache writes, because it is billing volume, not context size.
- Provider and model come from the last step that reported tokens. A mixed-model turn
  therefore names the last model while its total spans every step.
- `cacheHitPercent` is cache reads over input + cache reads + cache writes, and is
  `null` when that denominator is zero.
- The pill renders only when `turnUsage.total > 0`. It belongs to the turn's last
  assistant message, the one that owns the footer, and appears for error turns as well
  as `stop` turns.
- Both renderers draw the same markup: same outer fact span, `data-fact-priority="2"`,
  `data-turn-usage=""`, `aria-haspopup="dialog"`, the same classes and the same leading
  separator. The parity test pins this.
- No idle island. The card mounts only while open, through `NativeContext.overlays`; on
  touch it is the mobile sheet. Closing unmounts it.

## Decisions

### Why the aggregate lives on the turn context

Both the native footer and the React parity footer receive only `TurnGroupingContext`.
Computing the sum inside each renderer would duplicate the rule and let the two drift;
`buildTurnMessageState` computes it once per turn and hands the same value to both.

### Why the breakdown card is a React overlay and not native DOM

The card is static text in a grid, but it needs positioning, outside-press and Escape
dismissal, and a mobile sheet. Those already exist as Base UI tooltip and
`MobileOverlayPanel`; a native copy would re-implement focus and dismissal behavior. The
pill itself stays native because it sits in every footer, and an island per footer is
what the engine forbids.

### Why the provider row shows the last reporting step

A turn can switch models between steps. Naming every model would turn one row into a
list; naming the first would misattribute the answer the footer closes. The last
reporting step is the one that produced the final answer, and the total still covers
every step.

### Why the pill has no `aria-label`

The button's accessible name is its visible text, so a screen reader reads the compact
total, which is the one thing the control exists to say. An `aria-label` carrying only
the card title would replace that number with a label that says nothing about the turn.
The icon is `aria-hidden`.

### Why `tok` stays literal

The value is a unit abbreviation, not prose: `tok` and `tok/s` already read that way in
the work-status telemetry section, and translating them would make the compact pill
change width per locale. The labels around the values are translated; the unit is not.
