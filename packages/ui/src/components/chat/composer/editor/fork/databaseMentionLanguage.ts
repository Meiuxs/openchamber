import { RangeSetBuilder, StateField, type StateEffectType, type Transaction } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';

import { ensureSpriteSymbol } from '@/components/icon/iconSprite';
import { CHIP_TRAILING_PUNCTUATION, INLINE_REFERENCE_CHIP_CLASS, REFERENCE_CHIP_LABEL_CLASS } from '@/lib/messages/inlineMessageLinks';
import { useDbBindingStore } from '@/stores/useDbBindingStore';
import {
  databaseMentionChipForBinding,
  dbHandleFromMentionName,
  dbMentionTokenFor,
  type DatabaseMentionChip,
} from '../../../fork/dbMentionModel';
import { isMentionDismissed, scanMentions } from '../../language/mentions';
import type { ComposerLanguageContext } from '../../language/tokenize';

const DATABASE_CHIP_ICON_HREF = '#oc-database-2';

const chipInfoFor = (handle: string, context: ComposerLanguageContext): DatabaseMentionChip => {
  const fromContext = context.databaseMentionChips?.get(handle);
  if (fromContext) return {
    label: fromContext.label,
    title: fromContext.title,
    readonly: fromContext.readonly ?? false,
    modeLabel: fromContext.modeLabel ?? '',
    unavailable: fromContext.unavailable,
  };
  const bindingStore = useDbBindingStore.getState();
  for (const directoryState of Object.values(bindingStore.stateByDirectory)) {
    const binding = (directoryState.bindings ?? []).find((entry) => entry.id === handle);
    if (binding) return databaseMentionChipForBinding(binding);
  }
  return {
    label: handle,
    title: dbMentionTokenFor(handle),
    readonly: false,
    modeLabel: '',
  };
};

class DatabaseMentionChipWidget extends WidgetType {
  constructor(readonly chip: DatabaseMentionChip & { handle: string }) {
    super();
  }

  get label(): string {
    return this.chip.label;
  }

  eq(other: DatabaseMentionChipWidget): boolean {
    return other.chip.handle === this.chip.handle
      && other.chip.label === this.chip.label
      && other.chip.title === this.chip.title
      && other.chip.modeLabel === this.chip.modeLabel
      && other.chip.readonly === this.chip.readonly
      && other.chip.unavailable === this.chip.unavailable;
  }

  toDOM(view: EditorView): HTMLElement {
    const doc = view.dom.ownerDocument;
    ensureSpriteSymbol('database-2');
    const chip = doc.createElement('span');
    chip.className = this.chip.unavailable
      ? `${INLINE_REFERENCE_CHIP_CLASS.replace('text-foreground', 'text-muted-foreground')} border-dashed`
      : `${INLINE_REFERENCE_CHIP_CLASS} border-[color:var(--status-info)]`;
    chip.style.borderColor = 'var(--status-info)';
    chip.style.backgroundColor = 'color-mix(in srgb, var(--status-info) 10%, transparent)';
    chip.style.maxWidth = 'min(22rem, calc(100% - 2ch))';
    chip.dataset.dbMention = this.chip.handle;
    chip.dataset.mentionName = `db:${this.chip.handle}`;
    chip.title = this.chip.title;

    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'block size-[1.1em] shrink-0 text-[var(--status-info)]');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const use = doc.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', DATABASE_CHIP_ICON_HREF);
    svg.appendChild(use);

    const label = doc.createElement('span');
    label.className = REFERENCE_CHIP_LABEL_CLASS;
    label.textContent = this.chip.label;
    chip.append(svg, label);

    if (this.chip.modeLabel) {
      const mode = doc.createElement('span');
      mode.className = 'shrink-0 text-[0.75em] text-muted-foreground';
      mode.textContent = this.chip.modeLabel;
      chip.append(mode);
    }
    return chip;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

type DatabaseChipState = {
  chips: DecorationSet;
  glue: DecorationSet;
  typingEnd: number | null;
};

const chipGlue = Decoration.mark({ attributes: { style: 'white-space: nowrap' } });

const decorate = (
  text: string,
  context: ComposerLanguageContext,
  typingEnd: number | null,
): DatabaseChipState => {
  if (context.inputMode === 'shell' || !text) {
    return { chips: Decoration.none, glue: Decoration.none, typingEnd };
  }
  const ranges: Array<{ start: number; end: number; widget: DatabaseMentionChipWidget }> = [];
  for (const token of scanMentions(text, context.confirmedMentions)) {
    const handle = dbHandleFromMentionName(token.name);
    if (!handle) continue;
    if (isMentionDismissed(token.name, context.confirmedMentions)) continue;
    if (token.end === typingEnd) continue;
    const chip = chipInfoFor(handle, context);
    ranges.push({
      start: token.start,
      end: token.end,
      widget: new DatabaseMentionChipWidget({ ...chip, handle }),
    });
  }
  ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  const builder = new RangeSetBuilder<Decoration>();
  const glue = new RangeSetBuilder<Decoration>();
  let lastEnd = -1;
  for (const range of ranges) {
    if (range.start < lastEnd) continue;
    builder.add(range.start, range.end, Decoration.replace({ widget: range.widget }));
    lastEnd = range.end;
    const trailing = CHIP_TRAILING_PUNCTUATION.exec(text.slice(range.end, range.end + 8))?.[0];
    if (trailing) glue.add(range.start, range.end + trailing.length, chipGlue);
  }
  return { chips: builder.finish(), glue: glue.finish(), typingEnd };
};

const typedChangeEnd = (transaction: Transaction): number | null => {
  if (!transaction.isUserEvent('input') && !transaction.isUserEvent('delete')) return null;
  let end: number | null = null;
  transaction.changes.iterChangedRanges((_fromA, _toA, _fromB, toB) => {
    end = toB;
  });
  return end;
};

export function databaseMentionLanguage(
  initial: ComposerLanguageContext,
  setContextEffect: StateEffectType<ComposerLanguageContext>,
) {
  const contextField = StateField.define<ComposerLanguageContext>({
    create: () => initial,
    update(value, transaction) {
      for (const effect of transaction.effects) {
        if (effect.is(setContextEffect)) return effect.value;
      }
      return value;
    },
  });

  const decorationField = StateField.define<DatabaseChipState>({
    create: (state) => decorate(state.doc.toString(), initial, null),
    update(value, transaction) {
      const contextChanged = transaction.effects.some((effect) => effect.is(setContextEffect));
      if (!transaction.docChanged && !contextChanged) return value;
      const typingEnd = transaction.docChanged ? typedChangeEnd(transaction) : value.typingEnd;
      return decorate(
        transaction.state.doc.toString(),
        transaction.state.field(contextField),
        typingEnd,
      );
    },
    provide: (field) => [
      EditorView.decorations.from(field, (value) => value.chips),
      EditorView.atomicRanges.of((view) => view.state.field(field).chips),
      EditorView.outerDecorations.from(field, (value) => value.glue),
    ],
  });

  const dismissDatabaseChip = EditorView.domEventHandlers({
    dblclick(event, view) {
      const context = view.state.field(contextField);
      const target = event.target as HTMLElement | null;
      const chip = target && typeof target.closest === 'function'
        ? target.closest<HTMLElement>('[data-db-mention]')
        : null;
      const handle = chip?.dataset.dbMention;
      if (!context.mentionDismissal || !chip || !handle) return false;

      const start = view.posAtDOM(chip);
      let end: number | null = null;
      const chips = view.state.field(decorationField).chips;
      for (const cursor = chips.iter(); cursor.value; cursor.next()) {
        if (cursor.from <= start && cursor.to >= start) {
          end = cursor.to;
          break;
        }
      }
      if (end === null) return false;

      context.mentionDismissal.dismiss(`db:${handle}`);
      view.dispatch({ selection: { anchor: end }, effects: setContextEffect.of(context) });
      view.focus();
      event.preventDefault();
      return true;
    },
  });

  return [contextField, decorationField, dismissDatabaseChip];
}
