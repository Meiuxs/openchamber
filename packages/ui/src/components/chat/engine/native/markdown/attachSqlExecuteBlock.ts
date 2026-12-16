import React from 'react';
import { isSqlLanguage } from '@/lib/db-bindings/sql-execute';
import { islandHost } from '../dom';
import { SqlExecuteIsland, type IslandEntry, type IslandRenderState } from './markdownIslands';

interface SqlExecuteBlockOptions {
  language: string;
  proposal: boolean;
  card: HTMLElement;
  actionsElement: HTMLElement;
  live: { source: string; incomplete: boolean; sync: () => void };
  getState: () => IslandRenderState | null;
  surface: string;
  messageId: string | undefined;
  attachIsland: (host: HTMLElement, render: IslandEntry['render']) => void;
  removeEntry: (host: HTMLElement) => void;
  refresh: Array<() => void>;
  cleanup: Array<() => void>;
}

export function attachSqlExecuteBlock(options: SqlExecuteBlockOptions): void {
  if (!isSqlLanguage(options.language)) return;
  const { language, proposal, card, actionsElement, live } = options;
  let detachSql: (() => void) | undefined;
  const attachSql = (visible: boolean) => {
    if (!visible) {
      detachSql?.();
      detachSql = undefined;
      return;
    }
    if (detachSql) return;
    const host = islandHost('span');
    const panelHost = islandHost();
    actionsElement.prepend(host);
    const body = card.querySelector('[data-streamdown="code-block-body"]');
    if (body?.parentNode === card) card.insertBefore(panelHost, body.nextSibling);
    else card.append(panelHost);
    const remove = () => { host.remove(); panelHost.remove(); };
    options.attachIsland(host, (state) => React.createElement(SqlExecuteIsland, {
      directory: state.presentation.directory,
      source: live.source,
      language,
      sessionId: state.presentation.settledReply?.sessionId ?? state.presentation.sessionId ?? null,
      messageId: state.presentation.settledReply?.messageId ?? state.presentation.messageId ?? options.messageId ?? null,
      available: state.presentation.settled && options.surface === 'default' && !live.incomplete,
      buttonHost: host,
      panelHost,
    }));
    detachSql = () => {
      remove();
      options.removeEntry(host);
    };
  };
  const sync = () => attachSql(Boolean(
    !proposal && options.getState()?.presentation.settled && options.surface === 'default' && live.source.trim() && !live.incomplete,
  ));
  options.refresh.push(sync);
  const syncBody = live.sync;
  live.sync = () => { syncBody(); sync(); };
  sync();
  options.cleanup.push(() => { detachSql?.(); detachSql = undefined; });
}
