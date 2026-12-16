import React from 'react';
import { createPortal } from 'react-dom';
import type { PluginConfig } from 'streamdown';
import { useNativeMarkdownNavigation, type MarkdownActions } from '@/hooks/useNativeMarkdownNavigation';
import { useChatSurfaceMode } from '../../../useChatSurfaceMode';
import { useReplyCommandCode } from '../../../markdown/markdownCodeSource';
import { MarkdownMediaProvider } from '../../../markdown/MarkdownMediaContext';
import { MarkdownPresentationContext, type MarkdownPresentation } from '../../../markdown/MarkdownPresentationContext';
import { useSqlExecution } from '../../../markdown/SqlExecute';
import { ComposerPromptReadOnlyContext } from '@/lib/dictation/composerRecording';

export interface IslandEntry {
  id: number;
  host: HTMLElement;
  render: (state: IslandRenderState) => React.ReactNode;
}

export interface IslandRenderState {
  presentation: MarkdownPresentation;
  plugins: PluginConfig;
  streaming: boolean;
}

function Navigation({ directory, publish }: {
  directory: string;
  publish: (actions: MarkdownActions | null) => void;
}) {
  useNativeMarkdownNavigation(directory, publish);
  return null;
}

export function NativeMarkdownIslands({
  entries, state, content, sessionId, messageId, mediaMode, navigation, publish,
}: {
  entries: readonly IslandEntry[];
  state: IslandRenderState;
  content: string;
  sessionId?: string;
  messageId: string;
  mediaMode: 'assistant' | 'local';
  navigation: boolean;
  publish: (actions: MarkdownActions | null) => void;
}) {
  const { presentation } = state;
  return (
    <MarkdownPresentationContext.Provider value={presentation}>
      {navigation && <Navigation directory={presentation.directory} publish={publish} />}
      <MarkdownMediaProvider
        content={content}
        mode={mediaMode}
        directory={presentation.directory}
        settled={presentation.settled}
        sessionId={sessionId}
        messageId={messageId}
        onShowPopup={presentation.onShowPopup}
      >
        {entries.map((entry) => createPortal(<IslandContent entry={entry} state={state} />, entry.host, String(entry.id)))}
      </MarkdownMediaProvider>
    </MarkdownPresentationContext.Provider>
  );
}

const IslandContent = React.memo(({ entry, state }: { entry: IslandEntry; state: IslandRenderState }) => entry.render(state));

export function RunnableCodeIsland(props: {
  reply: NonNullable<MarkdownPresentation['settledReply']>;
  directory: string;
  source: string;
  language: string;
  output: HTMLElement;
}) {
  return useChatSurfaceMode() === 'peek' ? null : <RunnableCode {...props} />;
}

function RunnableCode({ reply, directory, source, language, output }: React.ComponentProps<typeof RunnableCodeIsland>) {
  const ReplyCommandCode = useReplyCommandCode();
  if (!ReplyCommandCode) return null;
  return (
    <ReplyCommandCode reply={reply} directory={directory} language={language} source={source}>
      {(command) => <>
        {command.button}
        {command.output && createPortal(command.output, output)}
      </>}
    </ReplyCommandCode>
  );
}


export function SqlExecuteIsland(props: {
  directory: string;
  source: string;
  language: string;
  sessionId: string | null;
  messageId: string | null;
  available: boolean;
  buttonHost: HTMLElement;
  panelHost: HTMLElement;
}) {
  const promptReadOnly = React.useContext(ComposerPromptReadOnlyContext);
  const { buttonHost, panelHost, source, ...input } = props;
  const sql = useSqlExecution({ ...input, sql: source, available: props.available && !promptReadOnly });
  if (!sql.available) return null;
  return (
    <>
      {createPortal(sql.button, buttonHost)}
      {createPortal(sql.panel, panelHost)}
    </>
  );
}
