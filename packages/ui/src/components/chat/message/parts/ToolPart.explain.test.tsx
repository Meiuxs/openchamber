import { act } from 'react';
import { expect, test } from 'bun:test';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';
import { OpenCode } from '@opencode/client';
import type { ToolPart as ToolPartData } from '@/lib/opencode/model';
import { SyncProvider } from '@/sync/sync-context';
import { I18nProvider } from '@/lib/i18n';
import { ThemeSystemContext, type ThemeContextValue } from '@/contexts/theme-system-context';
import { getDefaultTheme } from '@/lib/theme/themes';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useInputStore } from '@/sync/input-store';
import { ChatColumnSessionContext } from '@/components/chat/chatColumnSession';
import { ComposerPromptReadOnlyContext } from '@/lib/dictation/composerRecording';

const { default: ToolPart } = await import('./ToolPart');

const unexpectedThemeChange = (): never => { throw new Error('Rendering must not change the theme'); };
const theme = getDefaultTheme(false);
const themeContext: ThemeContextValue = {
  currentTheme: theme,
  availableThemes: [theme],
  setTheme: unexpectedThemeChange,
  customThemesLoading: false,
  reloadCustomThemes: unexpectedThemeChange,
  importTheme: unexpectedThemeChange,
  deleteImportedTheme: unexpectedThemeChange,
  customThemeIds: [],
  isSystemPreference: false,
  setSystemPreference: unexpectedThemeChange,
  themeMode: 'light',
  setThemeMode: unexpectedThemeChange,
  lightThemeId: theme.metadata.id,
  darkThemeId: getDefaultTheme(true).metadata.id,
  setLightThemePreference: unexpectedThemeChange,
  setDarkThemePreference: unexpectedThemeChange,
};

type Render = (part: ToolPartData, isExpanded?: boolean) => Promise<void>;

type HarnessOptions = {
  globalSessionId?: string;
  columnSessionId?: string;
  promptReadOnly?: boolean;
};

const withHarness = async (run: (render: Render, container: HTMLElement) => Promise<void>, options: HarnessOptions = {}) => {
  const happyWindow = new Window({ url: 'http://localhost' });
  const globals = {
    window: happyWindow,
    document: happyWindow.document,
    navigator: happyWindow.navigator,
    localStorage: happyWindow.localStorage,
    customElements: happyWindow.customElements,
    Node: happyWindow.Node,
    Text: happyWindow.Text,
    NodeList: happyWindow.NodeList,
    Element: happyWindow.Element,
    HTMLElement: happyWindow.HTMLElement,
    SVGElement: happyWindow.SVGElement,
    requestAnimationFrame: happyWindow.requestAnimationFrame.bind(happyWindow),
    cancelAnimationFrame: happyWindow.cancelAnimationFrame.bind(happyWindow),
    getComputedStyle: happyWindow.getComputedStyle.bind(happyWindow),
    ResizeObserver: happyWindow.ResizeObserver,
    MutationObserver: happyWindow.MutationObserver,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = Object.keys(globals).map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  );
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const sdk = OpenCode.make({
    baseUrl: 'http://localhost',
    fetch: async () => new Response('[]', { headers: { 'Content-Type': 'application/json' } }),
  });

  const render: Render = async (part, isExpanded = false) => {
    await act(async () => {
      root.render(
        <SyncProvider sdk={sdk} directory="/workspace">
          <I18nProvider>
            <ThemeSystemContext.Provider value={themeContext}>
              <ChatColumnSessionContext.Provider value={options.columnSessionId ? { sessionId: options.columnSessionId, directory: '/workspace' } : null}>
                <ComposerPromptReadOnlyContext.Provider value={options.promptReadOnly === true}>
                  <ToolPart part={part} isExpanded={isExpanded} isMobile={false} onToggle={() => {}} />
                </ComposerPromptReadOnlyContext.Provider>
              </ChatColumnSessionContext.Provider>
            </ThemeSystemContext.Provider>
          </I18nProvider>
        </SyncProvider>,
      );
    });
    await act(async () => {});
  };

  const previousDirectory = useDirectoryStore.getState().currentDirectory;
  const previousSession = useSessionUIStore.getState().currentSessionId;
  try {
    useDirectoryStore.setState({ currentDirectory: '/workspace' });
    useSessionUIStore.setState({ currentSessionId: options.globalSessionId ?? 'ses_explain' });
    useInputStore.setState({ pendingBtwComposerRequest: null });
    await run(render, container);
  } finally {
    useDirectoryStore.setState({ currentDirectory: previousDirectory });
    useSessionUIStore.setState({ currentSessionId: previousSession });
    await act(async () => { root.unmount(); });
    await happyWindow.happyDOM.abort();
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
};

const shellCall: ToolPartData = {
  id: 'prt_explain', sessionID: 'ses_explain', messageID: 'msg_explain',
  type: 'tool', tool: 'shell', callID: 'call_explain',
  state: {
    status: 'completed',
    input: { command: 'ls -la' },
    output: 'total 0\n-rw-r--r-- 1 user user 12 app.ts',
    metadata: { exit: 0 },
    time: { start: 1, end: 2 },
  },
};

const readCall: ToolPartData = {
  id: 'prt_read', sessionID: 'ses_explain', messageID: 'msg_explain',
  type: 'tool', tool: 'read', callID: 'call_read',
  state: {
    status: 'completed',
    input: { filePath: '/workspace/app.ts' },
    output: 'const answer = 42;',
    time: { start: 1, end: 2 },
  },
};

const explainButton = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-explain-tool]');

test('a shell row offers Explain with its command and output', async () => {
  await withHarness(async (render, container) => {
    await render(shellCall);
    const button = explainButton(container);
    expect(button).not.toBeNull();
    if (!button) return;

    await act(async () => {
      button.click();
    });

    const request = useInputStore.getState().consumePendingBtwComposerRequest('ses_explain');
    expect(request?.submit).toBe(true);
    expect(request?.text).toContain('```bash\nls -la\n```');
    expect(request?.text).toContain('-rw-r--r-- 1 user user 12 app.ts');
  });
});

test('a pinned column explains its own session, not the main chat', async () => {
  await withHarness(async (render, container) => {
    await render(shellCall);
    const button = explainButton(container);
    expect(button).not.toBeNull();
    if (!button) return;

    await act(async () => {
      button.click();
    });

    expect(useInputStore.getState().consumePendingBtwComposerRequest('ses_main')).toBeNull();
    const request = useInputStore.getState().consumePendingBtwComposerRequest('ses_explain');
    expect(request?.submit).toBe(true);
    expect(request?.text).toContain('```bash\nls -la\n```');
  }, { globalSessionId: 'ses_main', columnSessionId: 'ses_explain' });
});

test('a read-only chat row has no Explain', async () => {
  await withHarness(async (render, container) => {
    await render(shellCall);
    expect(explainButton(container)).toBeNull();
  }, { promptReadOnly: true });
});

test('a non-shell tool row has no Explain', async () => {
  await withHarness(async (render, container) => {
    await render(readCall);
    expect(explainButton(container)).toBeNull();
  });
});
