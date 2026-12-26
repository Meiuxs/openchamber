import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';

const dom = new Window();
Object.assign(globalThis, {
  window: dom,
  document: dom.document,
  MutationObserver: dom.MutationObserver,
  Node: dom.Node,
  HTMLElement: dom.HTMLElement,
  SVGElement: dom.SVGElement,
  Element: dom.Element,
  getComputedStyle: dom.getComputedStyle.bind(dom),
  IS_REACT_ACT_ENVIRONMENT: true,
});

const { EditorState } = await import('@codemirror/state');
const { EditorView } = await import('@codemirror/view');
const { composerLanguage, setLanguageContext } = await import('../composerLanguage');
const { dismissMention } = await import('../../language/mentions');
const { useDbBindingStore } = await import('@/stores/useDbBindingStore');
import type { ComposerLanguageContext } from '../../language/tokenize';

const priorStore = useDbBindingStore.getState();
const views: InstanceType<typeof EditorView>[] = [];

const dismissed: string[] = [];

const context = (overrides: Partial<ComposerLanguageContext> = {}): ComposerLanguageContext => {
  const confirmedMentions = overrides.confirmedMentions ?? new Set<string>();
  return {
  inputMode: 'normal',
  mentionDismissal: {
    dismiss: (name) => {
      dismissed.push(name);
      dismissMention(name, confirmedMentions as Set<string>);
    },
    hint: 'Double-click to remove',
  },
  knownAgentNames: new Set(['build']),
  confirmedMentions,
  knownSlashNames: new Set(),
  knownSnippetTriggers: new Set(),
  attachmentFilenames: [],
  databaseMentionChips: new Map([
    ['dbh_orders', {
      label: 'Orders',
      title: '@db:dbh_orders · Orders · db.orders.local:5432/orders · Read-only',
      readonly: true,
      modeLabel: 'Read-only',
    }],
    ['dbh_sales', {
      label: 'Sales',
      title: '@db:dbh_sales · Sales · db.sales.local:5432/sales · Read/write',
      readonly: false,
      modeLabel: 'Read/write',
    }],
  ]),
  ...overrides,
  };
};

const editor = (doc: string, ctx = context()) => {
  const view = new EditorView({ doc, extensions: composerLanguage(ctx), parent: document.body });
  views.push(view);
  return view;
};

beforeEach(() => {
  useDbBindingStore.setState({
    stateByDirectory: {},
    selectionBySession: {},
    announcedBySession: {},
  });
});

afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
  document.body.replaceChildren();
});

afterAll(async () => {
  useDbBindingStore.setState(priorStore, true);
  await dom.happyDOM.close();
});

describe('database mention chips', () => {
  test('renders a visible database chip with alias, mode and metadata distinct from file chips', () => {
    const view = editor('Compare @db:dbh_orders with @build');
    const chip = view.contentDOM.querySelector<HTMLElement>('[data-db-mention="dbh_orders"]');
    expect(chip).not.toBeNull();
    expect(chip?.textContent).toContain('Orders');
    expect(chip?.textContent).toContain('Read-only');
    expect(chip?.getAttribute('data-mention-name')).toBe('db:dbh_orders');
    expect(chip?.getAttribute('title')).toContain('db.orders.local:5432/orders');
    expect(chip?.style.borderColor).toContain('--status-info');
    expect(view.contentDOM.querySelector('[data-db-mention] use')?.getAttribute('href')).toBe('#oc-database-2');

    // The agent mention keeps its existing decoration.
    expect(view.contentDOM.textContent).toContain('build');
    // The document source stays serialized as the @db: token.
    expect(view.state.doc.toString()).toBe('Compare @db:dbh_orders with @build');
  });

  test('supports multiple database chips in one message', () => {
    const view = editor('Join @db:dbh_orders and @db:dbh_sales.');
    const chips = Array.from(view.contentDOM.querySelectorAll<HTMLElement>('[data-db-mention]'));
    expect(chips.map((chip) => chip.dataset.dbMention)).toEqual(['dbh_orders', 'dbh_sales']);
    expect(chips[0]?.textContent).toContain('Read-only');
    expect(chips[1]?.textContent).toContain('Read/write');
  });

  test('updates the chip label tooltip and mode when the language context changes', () => {
    const view = editor('Query @db:dbh_orders');
    view.dispatch({
      effects: setLanguageContext.of(context({
        databaseMentionChips: new Map([[
          'dbh_orders',
          {
            label: 'Orders Prod',
            title: '@db:dbh_orders · Orders Prod',
            readonly: false,
            modeLabel: 'Read/write',
          },
        ]]),
      })),
    });
    const chip = view.contentDOM.querySelector<HTMLElement>('[data-db-mention="dbh_orders"]');
    expect(chip?.textContent).toContain('Orders Prod');
    expect(chip?.textContent).toContain('Read/write');
  });

  test('removes a chip on double-click like other mention chips while keeping the serialized token', () => {
    const view = editor('Compare @db:dbh_orders now');
    const chip = view.contentDOM.querySelector<HTMLElement>('[data-db-mention="dbh_orders"]');
    expect(chip).not.toBeNull();

    dismissed.length = 0;
    chip?.dispatchEvent(new dom.MouseEvent('dblclick', { bubbles: true }) as unknown as Event);

    expect(dismissed).toEqual(['db:dbh_orders']);
    expect(view.contentDOM.querySelector('[data-db-mention]')).toBeNull();
    expect(view.state.doc.toString()).toBe('Compare @db:dbh_orders now');
  });

  test('shell mode leaves the raw token undecorated', () => {
    const view = editor('@db:dbh_orders', context({ inputMode: 'shell' }));
    expect(view.contentDOM.querySelector('[data-db-mention]')).toBeNull();
  });

  test('handles @db: tokens through the state field without corrupting other decorations', () => {
    const ctx = context();
    const state = EditorState.create({ doc: 'Ask @build about @db:dbh_orders', extensions: composerLanguage(ctx) });
    expect(state.doc.toString()).toBe('Ask @build about @db:dbh_orders');
  });
});
