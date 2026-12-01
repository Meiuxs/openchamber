import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { HoverTooltip } from '@/components/ui/row-tooltip';
import { toast } from '@/components/ui';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { copyTextToClipboard } from '@/lib/clipboard';
import { useI18n } from '@/lib/i18n';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { bindingSlugOf, listDbBindings, resolveEffectiveBinding, type DbBindingChoice } from '@/lib/db-bindings/dsn';
import {
  SQL_DISPLAY_ROW_LIMIT,
  formatSqlContext,
  isSqlLanguage,
  parseSqlExecuteResponse,
  sqlCellText,
  sqlColumnsOf,
  sqlResultKey,
  sqlResultToCsv,
  sqlResultToJson,
  sqlResultToMarkdown,
  sqlSummaryOf,
  type SqlExecutionResult,
  type SqlStatementResult,
} from '@/lib/db-bindings/sql-execute';
import { selectMcpServersForDirectory, useMcpConfigStore } from '@/stores/useMcpConfigStore';
import { useDbBindingStore } from '@/stores/useDbBindingStore';
import { useSqlExecutionStore } from '@/stores/useSqlExecutionStore';
import { useInputStore } from '@/sync/input-store';

export type SqlExecuteControls = {
  available: boolean;
  button: React.ReactNode;
  panel: React.ReactNode;
};

type Translate = ReturnType<typeof useI18n>['t'];

const modeLabelOf = (binding: DbBindingChoice, t: Translate): string => (
  binding.spec.readonly ? t('settings.db.grid.readonly') : t('settings.db.grid.readwrite')
);

const bindingLabelOf = (binding: DbBindingChoice): string => (
  binding.spec.alias.trim() || bindingSlugOf(binding.entryName)
);

const resultTextOf = (result: SqlExecutionResult, t: Translate): string => {
  if (!result.ok) return result.code === 'READONLY_VIOLATION'
    ? `${t('markdownRenderer.code.sql.readonlyBlocked')}\n${result.error}`
    : result.error;
  if (result.statements.length === 0) return t('markdownRenderer.code.sql.empty');
  return result.statements.map((statement, index) => {
    const heading = `${t('markdownRenderer.code.sql.statementHeading', { index: index + 1 })} · ${t('markdownRenderer.code.sql.rowsLabel', { count: statement.count })}`;
    const summary = sqlSummaryOf(statement.sql ?? '');
    const table = sqlResultToCsv(statement);
    return [summary ? `${heading} · ${summary}` : heading, table].filter((part) => part !== '').join('\n');
  }).join('\n\n');
};

const StatementTable = ({ statement, emptyLabel }: { statement: SqlStatementResult; emptyLabel: string }) => {
  const columns = sqlColumnsOf(statement.rows);
  if (columns.length === 0) {
    return <div className="px-3 py-2 typography-meta text-muted-foreground">{emptyLabel}</div>;
  }
  const rows = statement.rows.slice(0, SQL_DISPLAY_ROW_LIMIT);
  return (
    <div className="max-h-72 overflow-auto">
      <table className="w-full border-collapse text-[length:var(--text-code)]">
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column} className="sticky top-0 border-b border-[color-mix(in_srgb,var(--border)_70%,transparent)] bg-[var(--surface-background)] px-2 py-1 text-start font-medium">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {columns.map((column) => {
                const text = sqlCellText(row[column]);
                return (
                  <td key={column} className="max-w-64 truncate border-b border-[color-mix(in_srgb,var(--border)_40%,transparent)] px-2 py-1 align-top" title={text}>
                    {text}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

const CopyMenuItem = ({ label, onSelect }: { label: string; onSelect: () => void }) => (
  <DropdownMenuItem className="typography-meta" onSelect={onSelect}>{label}</DropdownMenuItem>
);

export const useSqlExecution = (input: {
  sql: string;
  language: string;
  directory: string;
  sessionId: string | null;
  messageId: string | null;
  available: boolean;
}): SqlExecuteControls => {
  const { t } = useI18n();
  const [confirming, setConfirming] = React.useState(false);
  const allServers = useMcpConfigStore((state) => selectMcpServersForDirectory(state, input.directory || null));
  const bindings = React.useMemo(() => listDbBindings(allServers), [allServers]);
  const primaryEntry = useDbBindingStore((state) => (
    input.directory ? state.primaryByDirectory[input.directory] ?? null : null
  ));
  const selectedEntry = useDbBindingStore((state) => (
    input.sessionId ? state.selectionBySession[input.sessionId] ?? null : null
  ));
  const binding = resolveEffectiveBinding(bindings, primaryEntry, selectedEntry);
  const resultKey = input.sessionId && input.messageId
    ? sqlResultKey(input.sessionId, input.messageId, input.sql)
    : '';
  const execution = useSqlExecutionStore((state) => (resultKey ? state.byKey[resultKey] : undefined));
  const running = execution?.status === 'running';

  const copy = React.useCallback(async (text: string) => {
    const copied = await copyTextToClipboard(text);
    if (copied.ok) toast.success(t('markdownRenderer.code.sql.copied'));
  }, [t]);

  const execute = React.useCallback(async () => {
    if (!binding || !resultKey || !input.sessionId) return;
    setConfirming(false);
    useSqlExecutionStore.getState().setRun(resultKey);
    let result: SqlExecutionResult;
    try {
      const response = await runtimeFetch('/api/db/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-opencode-directory': input.directory },
        body: JSON.stringify({
          alias: bindingSlugOf(binding.entryName),
          sql: input.sql,
          dbhubVersion: binding.spec.dbhubVersion,
        }),
      });
      const payload = await response.json().catch(() => null);
      result = parseSqlExecuteResponse(payload);
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    useSqlExecutionStore.getState().setResult(resultKey, result);
    useInputStore.getState().appendSessionSyntheticPart(input.sessionId, {
      text: formatSqlContext({
        template: t(result.ok
          ? 'markdownRenderer.code.sql.contextTemplate'
          : 'markdownRenderer.code.sql.contextErrorTemplate'),
        binding: bindingLabelOf(binding),
        mode: modeLabelOf(binding, t),
        sql: input.sql,
        result: resultTextOf(result, t),
      }),
      synthetic: true,
    });
  }, [binding, input.directory, input.sessionId, input.sql, resultKey, t]);

  const runnable = input.available && isSqlLanguage(input.language) && input.sql.trim() !== ''
    && binding !== null && resultKey !== '';

  if (!runnable || !binding) return { available: false, button: null, panel: null };

  const label = t('markdownRenderer.code.actions.executeSqlTitle');
  const bindingLabel = bindingLabelOf(binding);
  const modeLabel = modeLabelOf(binding, t);
  const result = execution?.status === 'done' ? execution.result : null;

  const button = (
    <HoverTooltip label={label}>
      <Button
        variant="ghost"
        size="xs"
        data-export-ignore
        data-sql-execute
        disabled={running}
        aria-label={label}
        onClick={() => {
          if (binding.spec.readonly) void execute();
          else setConfirming(true);
        }}
      >
        {running ? <Spinner className="size-3.5" /> : <Icon name="play" className="size-3.5" />}
      </Button>
    </HoverTooltip>
  );

  const panel = (
    <>
      {execution ? (
        <div data-sql-result className="border-t border-[color-mix(in_srgb,var(--border)_70%,transparent)]">
          <div className="flex min-h-8 flex-wrap items-center gap-1.5 px-3 typography-meta">
            {running ? <Spinner className="size-3.5 shrink-0" /> : result?.ok
              ? <Icon name="check" className="size-3.5 shrink-0 text-[var(--status-success)]" />
              : <Icon name="error-warning" className="size-3.5 shrink-0 text-[var(--status-error)]" />}
            <span className={result && !result.ok ? 'text-[var(--status-error)]' : undefined}>
              {running
                ? t('markdownRenderer.code.sql.running')
                : result?.ok ? t('markdownRenderer.code.sql.done') : t('markdownRenderer.code.sql.failed')}
            </span>
            <span className="text-muted-foreground">{bindingLabel} · {modeLabel}</span>
            {!running && <span className="ms-auto text-muted-foreground">{t('markdownRenderer.code.sql.contextAdded')}</span>}
            {result?.ok && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="xs" aria-label={t('markdownRenderer.code.sql.copyTitle')}>
                    <Icon name="file-copy" className="size-3.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <CopyMenuItem label={t('markdownRenderer.code.sql.copyJson')} onSelect={() => void copy(sqlResultToJson(result))} />
                  <CopyMenuItem label={t('markdownRenderer.code.sql.copyMarkdown')} onSelect={() => void copy(sqlResultToMarkdown(result))} />
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
          {result && !result.ok ? (
            <div className="border-t border-[color-mix(in_srgb,var(--border)_70%,transparent)] px-3 py-2 typography-meta text-[var(--status-error)]">
              {result.code === 'READONLY_VIOLATION' && (
                <div className="font-medium">{t('markdownRenderer.code.sql.readonlyBlocked')}</div>
              )}
              <div className="break-words">{result.error}</div>
            </div>
          ) : null}
          {result?.ok ? result.statements.map((statement, index) => (
            <div key={index} data-sql-statement className="border-t border-[color-mix(in_srgb,var(--border)_70%,transparent)]">
              <div className="flex min-h-8 flex-wrap items-center gap-2 px-3 typography-meta">
                <span className="font-medium">{t('markdownRenderer.code.sql.statementHeading', { index: index + 1 })}</span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground">{sqlSummaryOf(statement.sql ?? '')}</span>
                <span className="text-muted-foreground">{t('markdownRenderer.code.sql.rowsLabel', { count: statement.count })}</span>
                {(statement.truncated || statement.rows.length > SQL_DISPLAY_ROW_LIMIT) && (
                  <span className="text-muted-foreground">{t('markdownRenderer.code.sql.truncatedLabel')}</span>
                )}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="xs" aria-label={t('markdownRenderer.code.sql.copyTitle')}>
                      <Icon name="file-copy" className="size-3.5" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <CopyMenuItem label={t('markdownRenderer.code.sql.copyJson')} onSelect={() => void copy(sqlResultToJson(result, statement))} />
                    <CopyMenuItem label={t('markdownRenderer.code.sql.copyMarkdown')} onSelect={() => void copy(sqlResultToMarkdown(result, statement))} />
                    <CopyMenuItem label={t('markdownRenderer.code.sql.copyCsv')} onSelect={() => void copy(sqlResultToCsv(statement))} />
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
              <StatementTable statement={statement} emptyLabel={t('markdownRenderer.code.sql.empty')} />
            </div>
          )) : null}
          {result?.ok ? result.messages.map((message, index) => (
            <div key={index} className="border-t border-[color-mix(in_srgb,var(--border)_70%,transparent)] px-3 py-1 typography-meta text-muted-foreground">
              {message}
            </div>
          )) : null}
        </div>
      ) : null}
      <Dialog open={confirming} onOpenChange={(open) => { if (!open) setConfirming(false); }}>
        <DialogContent data-sql-confirm>
          <DialogHeader>
            <DialogTitle>{t('markdownRenderer.code.sql.confirmTitle', { binding: bindingLabel })}</DialogTitle>
            <DialogDescription>{t('markdownRenderer.code.sql.confirmHint')}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-wrap items-center gap-2 typography-meta text-muted-foreground">
            <span>{bindingLabel}</span>
            <span>·</span>
            <span>{modeLabel}</span>
          </div>
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--surface-muted)] px-3 py-2 font-mono text-[length:var(--text-code)]">
            {input.sql}
          </pre>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              {t('chat.appLink.confirm.cancel')}
            </Button>
            <Button variant="destructive" data-sql-confirm-action onClick={() => void execute()}>
              {t('markdownRenderer.code.sql.confirmAction')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );

  return { available: true, button, panel };
};
