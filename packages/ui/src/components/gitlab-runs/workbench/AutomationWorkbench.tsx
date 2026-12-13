/**
 * The automation workbench: every run that needs a person, in one place.
 *
 * The page resolves its scope first and hands the rest to `WorkbenchBody`, so a
 * project that no longer exists can never be read as "all projects" by mistake.
 * The body owns the ledger, the memory of what the person was reading, and the
 * split between the list and the run they opened.
 */
import * as React from 'react';

import { toast } from '@/components/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useMinuteTickerNow } from '@/hooks/useDurationTicker';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useUIStore } from '@/stores/useUIStore';
import type { ProjectEntry } from '@/lib/api/types';

import { POLL_INTERVAL_MS, clockOf, formatAge, projectLabelOf, sessionTrailOf, type Run } from '../runModel';
import { useGitlabRuns } from '../useGitlabRuns';
import { useRunAccounts } from '../useRunAccounts';
import { HistoryTab } from './HistoryTab';
import { RunDetailPane } from './RunDetailPane';
import { RunList } from './RunList';
import { openRunSession } from './openRunSession';
import { useSessionTitles } from './useSessionTitles';
import {
  commentUrlOf,
  crossTabOf,
  filterHistory,
  filterRuns,
  layoutOf,
  matchedSessionTitle,
  stateOf,
  type RunIntent,
  type HistoryFilter,
  type WorkbenchTab,
} from './runCopy';
import { useRunActionRequest } from './useRunActionRequest';
import { WorkbenchHeader } from './WorkbenchHeader';

const detailScrollByRun = new Map<string, number>();

const WorkbenchBody: React.FC<{
  scope: string;
  project: ProjectEntry | null;
  projects: readonly ProjectEntry[];
}> = ({ scope, project, projects }) => {
  const { t } = useI18n();
  const scopeGlobal = scope === '__all__';
  const directory = scopeGlobal ? null : (project?.path ?? null);
  const { runs, bot, dispatch, automation, error, loading, notBound, refresh } = useGitlabRuns(directory, { includeDone: scopeGlobal });
  const accountsFor = useRunAccounts();
  const now = useMinuteTickerNow(true);
  const lastProjectId = useUIStore((state) => state.automationWorkbenchMemory.lastProjectId);
  const removedSessionIdsList = useUIStore((state) => state.automationWorkbenchMemory.removedSessionIds);

  // The tab lives in the store, not in this component: the sidebar entry for
  // the sessions archive opens the same workbench and must be able to land on
  // its own tab even when the workbench is already mounted.
  const tab = useUIStore((state) => state.automationWorkbenchMemory.tab);
  const isMobile = useUIStore((state) => state.isMobile);
  const [selectedKey, setSelectedKey] = React.useState<string | null>(() => useUIStore.getState().automationWorkbenchMemory.selectedKey);
  const initialScrollTop = React.useRef(useUIStore.getState().automationWorkbenchMemory.scrollTop);
  const [query, setQuery] = React.useState('');
  const [projectFilter, setProjectFilter] = React.useState('__all__');
  const [historyFilter, setHistoryFilter] = React.useState<HistoryFilter>('all');
  const [lastUpdated, setLastUpdated] = React.useState<number | null>(null);
  const [width, setWidth] = React.useState<number | null>(null);
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const searchWrapRef = React.useRef<HTMLDivElement | null>(null);
  const restoredScroll = React.useRef(false);

  const { request, dialog } = useRunActionRequest({
    projects,
    fallbackProject: project,
    accountsFor,
    onRefresh: refresh,
  });

  const allRuns = React.useMemo(() => runs ?? [], [runs]);
  const labelOf = React.useCallback(
    (run: Run) => projectLabelOf(projects.find((entry) => entry.id === run.projectEntryId)),
    [projects],
  );
  // A session has no surface of its own; it is reached through its run. The
  // titles are read only once the person is actually searching, and only after
  // the typing pauses, so opening the page stays one request.
  const [titlesQuery, setTitlesQuery] = React.useState('');
  React.useEffect(() => {
    const next = query.trim();
    if (next.length < 2) {
      setTitlesQuery('');
      return undefined;
    }
    const timer = setTimeout(() => setTitlesQuery(next), 250);
    return () => clearTimeout(timer);
  }, [query]);
  const sessionTitleRequests = React.useMemo(() => (
    titlesQuery.length < 2
      ? []
      : allRuns
        .filter((run) => projectFilter === '__all__' || run.projectEntryId === projectFilter)
        .flatMap((run) => sessionTrailOf(run).map(({ sessionId }) => ({
          sessionId,
          directory: run.worktreePath ?? run.projectDirectory ?? null,
        })))
  ), [allRuns, projectFilter, titlesQuery]);
  const sessionTitles = useSessionTitles(sessionTitleRequests);
  const visible = React.useMemo(
    () => filterRuns(allRuns, { query, projectFilter, projectLabelOf: labelOf, sessionTitles }),
    [allRuns, labelOf, projectFilter, query, sessionTitles],
  );
  // Why a row is in the result, when only a session title matched: the row has
  // to say so, or a run whose own fields look unrelated seems to appear at random.
  const matchedSessions = React.useMemo(() => {
    const needle = query.trim();
    const map = new Map<string, string>();
    if (!needle) return map;
    for (const run of visible) {
      const title = matchedSessionTitle(run, needle, sessionTitles);
      if (title) map.set(run.key, title);
    }
    return map;
  }, [query, sessionTitles, visible]);
  const selected = allRuns.find((run) => run.key === selectedKey) ?? null;
  const layout = width === null ? 'split' : layoutOf(width);
  const stacked = layout === 'stacked';
  const removedSessionIds = React.useMemo(() => new Set(removedSessionIdsList), [removedSessionIdsList]);

  React.useEffect(() => {
    if (runs !== null) setLastUpdated(Date.now());
  }, [runs]);

  React.useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width;
      if (typeof next === 'number') setWidth(next);
    });
    observer.observe(element);
    setWidth(element.getBoundingClientRect().width);
    return () => observer.disconnect();
  }, []);

  // Restore the list position only once the rows are there to scroll.
  React.useEffect(() => {
    if (restoredScroll.current || runs === null) return;
    restoredScroll.current = true;
    if (scrollRef.current) scrollRef.current.scrollTop = initialScrollTop.current;
  }, [runs]);

  // The run left the ledger: only a successful read may say so.
  const vanished = selectedKey !== null && selected === null && runs !== null && !loading && !error;
  React.useEffect(() => {
    if (!vanished) return;
    setSelectedKey(null);
    useUIStore.getState().setAutomationWorkbenchMemory({ selectedKey: null });
    toast.info(t('gitlabRuns.workbench.gone'));
  }, [t, vanished]);

  const selectTab = (next: WorkbenchTab) => {
    useUIStore.getState().setAutomationWorkbenchMemory({ tab: next });
  };
  const select = (key: string) => {
    setSelectedKey(key);
    useUIStore.getState().setAutomationWorkbenchMemory({ selectedKey: key });
  };
  const back = () => {
    setSelectedKey(null);
    useUIStore.getState().setAutomationWorkbenchMemory({ selectedKey: null });
  };
  const onSessionRemoved = (sessionId: string) => {
    const next = [...new Set([...removedSessionIdsList, sessionId])];
    useUIStore.getState().setAutomationWorkbenchMemory({ removedSessionIds: next });
  };

  const close = () => {
    detailScrollByRun.clear();
    useUIStore.getState().closeAutomationWorkbench({ clearMemory: true });
  };
  const onPageKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target;
    if (target instanceof HTMLElement) {
      const tag = target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) return;
    }
    event.preventDefault();
    searchWrapRef.current?.querySelector('input')?.focus();
  };
  const openSettings = (projectId: string | null) => {
    const ui = useUIStore.getState();
    ui.closeAutomationWorkbench({ clearMemory: false });
    if (projectId) ui.setSettingsProjectsSelectedId(projectId);
    ui.setSettingsPage('projects');
    ui.setSettingsDialogOpen(true);
  };
  const bindAccount = () => {
    const ui = useUIStore.getState();
    ui.closeAutomationWorkbench({ clearMemory: false });
    ui.setSettingsPage('git');
    ui.setSettingsDialogOpen(true);
  };
  const openSession = (run: Run, sessionId: string, title: string | null | undefined) => {
    openRunSession(run, sessionId, title ?? null, {
      isMobile,
      panelUnavailableMessage: t('gitlabRuns.workbench.panelUnavailable'),
    });
  };
  const onIntent = (run: Run, intent: RunIntent) => {
    if (intent === 'open-issue') {
      if (run.issueUrl) window.open(run.issueUrl, '_blank', 'noopener,noreferrer');
      return;
    }
    if (intent === 'view-comments') {
      const url = commentUrlOf(run);
      if (url) window.open(url, '_blank', 'noopener,noreferrer');
      return;
    }
    request(run, intent);
  };

  const projectOptions = React.useMemo(() => {
    const ids = [...new Set(allRuns
      .map((run) => run.projectEntryId)
      .filter((id): id is string => Boolean(id)))];
    return ids
      .map((id) => ({ id, label: projectLabelOf(projects.find((entry) => entry.id === id)) }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [allRuns, projects]);

  const workbenchRuns = visible.filter((run) => stateOf(run) !== 'done');
  const historyVisible = React.useMemo(
    () => filterHistory(visible, historyFilter),
    [historyFilter, visible],
  );
  const filteredOut = visible.length === 0 && (query.trim().length > 0 || projectFilter !== '__all__');
  // A search that matches only the other tab is not "nothing found": the person
  // typed a real name, and the answer is one tab away.
  const crossTab: WorkbenchTab | null = crossTabOf(tab, query, tab === 'history' ? historyVisible : visible, workbenchRuns);
  const needsAccountBanner = !scopeGlobal && allRuns.length > 0
    && accountsFor(allRuns[0].origin).length === 0;
  const updatedLabel = lastUpdated === null
    ? ''
    : (formatAge(new Date(lastUpdated).toISOString()) ?? clockOf(new Date(lastUpdated).toISOString()));
  const stale = lastUpdated !== null && now - lastUpdated > 3 * POLL_INTERVAL_MS;
  const dispatchStale = Boolean(dispatch?.lastTickAt)
    && now - Date.parse(dispatch?.lastTickAt ?? '') > 3 * POLL_INTERVAL_MS;
  const dispatchLabel = dispatch?.lastTickAt
    ? t('gitlabRuns.workbench.lastCheck', {
      time: formatAge(dispatch.lastTickAt) ?? clockOf(dispatch.lastTickAt),
    })
    : null;

  const bannerNodes: React.ReactNode[] = [];
  if (error) {
    bannerNodes.push(
      <div key="error" className="mx-3 mb-2 flex items-center justify-between rounded-lg bg-[var(--status-error-background)] px-3 py-2">
        <span className="typography-meta text-[var(--status-error-text)]">
          {t('gitlabRuns.page.error.title')} · {t('gitlabRuns.page.error.detail')}
        </span>
        <Button size="sm" variant="outline" className="h-9 md:h-7" onClick={refresh}>{t('gitlabRuns.page.error.retry')}</Button>
      </div>,
    );
  }
  if (!scopeGlobal && automation?.enabled === false) {
    bannerNodes.push(
      <div key="automation-off" className="mx-3 mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[var(--status-warning-background)] px-3 py-2">
        <span className="typography-meta text-[var(--status-warning-text)]">
          {t('gitlabRuns.workbench.automationOff')}
        </span>
        <Button size="sm" variant="outline" className="h-9 md:h-7" onClick={() => openSettings(project?.id ?? null)}>
          {t('gitlabRuns.workbench.openSettings')}
        </Button>
      </div>,
    );
  } else if (!scopeGlobal && (bot === 'invalid' || bot === 'missing')) {
    bannerNodes.push(
      <div key="bot" className="mx-3 mb-2 rounded-lg bg-[var(--status-error-background)] px-4 py-3">
        <p className="typography-ui-label font-medium text-[var(--status-error-text)]">
          {t(bot === 'missing' ? 'gitlabRuns.page.botMissing.title' : 'gitlabRuns.page.botInvalid.title')}
        </p>
        <p className="mt-1 typography-meta text-muted-foreground">{t('gitlabRuns.page.botInvalid.detail')}</p>
        <Button size="sm" variant="outline" className="mt-2 h-9 md:h-7" onClick={() => openSettings(project?.id ?? null)}>
          {t('gitlabRuns.page.botInvalid.openSettings')}
        </Button>
      </div>,
    );
  }
  if (dispatch?.lastTickError) {
    bannerNodes.push(
      <div key="dispatch" className="mx-3 mb-2 rounded-lg bg-[var(--status-warning-background)] px-4 py-3">
        <p className="typography-ui-label font-medium text-[var(--status-warning-text)]">
          {t('gitlabRuns.page.dispatchError')}
        </p>
        <p className="mt-1 break-words typography-meta text-muted-foreground">{dispatch.lastTickError}</p>
      </div>,
    );
  }
  if (needsAccountBanner) {
    bannerNodes.push(
      <div key="account" className="mx-3 mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[var(--status-warning-background)] px-3 py-2">
        <span className="typography-meta text-[var(--status-warning-text)]">{t('gitlabRuns.workbench.accountMissing')}</span>
        <Button size="sm" variant="outline" className="h-9 md:h-7" onClick={bindAccount}>{t('gitlabRuns.workbench.bindAccount')}</Button>
      </div>,
    );
  }
  const banners = <>{bannerNodes.slice(0, 2)}</>;

  const listColumn = (
    <div
      className={cn(
        'flex min-h-0 flex-col',
        stacked ? 'w-full' : 'w-2/5 min-w-[440px] border-e border-edge-muted',
        // Narrow screens show one level at a time, but the list stays mounted so
        // coming back lands at the row the person left.
        stacked && selected && 'hidden',
      )}
    >
      <div className="flex items-center gap-1 border-b border-edge-muted px-3 py-1.5">
        <button
          type="button"
          aria-pressed={tab === 'workbench'}
          onClick={() => selectTab('workbench')}
          className={cn(
            'min-h-9 rounded-md px-2.5 py-1 typography-meta md:min-h-0',
            tab === 'workbench' ? 'oc-raised bg-[var(--surface-elevated)] font-medium text-foreground' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {t('gitlabRuns.workbench.tab.workbench')}
        </button>
        <button
          type="button"
          aria-pressed={tab === 'history'}
          onClick={() => selectTab('history')}
          className={cn(
            'min-h-9 rounded-md px-2.5 py-1 typography-meta md:min-h-0',
            tab === 'history' ? 'oc-raised bg-[var(--surface-elevated)] font-medium text-foreground' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {t('gitlabRuns.workbench.tab.history')}
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2 px-3 py-2">
        <div ref={searchWrapRef} className="min-w-0 flex-1">
          <Input
            inputSize="compact"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('gitlabRuns.filter.search')}
            aria-label={t('gitlabRuns.filter.search')}
            className="min-w-0 flex-1 max-md:h-9"
          />
        </div>
        {scopeGlobal ? (
          <Select
            value={projectFilter}
            onValueChange={setProjectFilter}
          >
            <SelectTrigger className="h-9 w-fit max-w-56 md:h-7" aria-label={t('gitlabRuns.filter.project')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">{t('gitlabRuns.filter.all')}</SelectItem>
              {projectOptions.map((option) => (
                <SelectItem key={option.id} value={option.id}>{option.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
      </div>
      <div
        ref={scrollRef}
        onScroll={(event) => useUIStore.getState().setAutomationWorkbenchMemory({ scrollTop: event.currentTarget.scrollTop })}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        {notBound ? (
          <div className="mx-4 mt-8 rounded-lg px-4 py-6">
            <p className="typography-ui-label font-medium">{t('gitlabIssue.error.notGitlab')}</p>
            <Button size="sm" variant="outline" className="mt-3 h-9 md:h-7" onClick={() => openSettings(project?.id ?? null)}>
              {t('gitlabRuns.page.botInvalid.openSettings')}
            </Button>
          </div>
        ) : loading && runs === null ? (
          <p className="mx-4 mt-8 typography-meta text-muted-foreground">{t('gitlabRuns.page.loading')}</p>
        ) : error && runs === null ? (
          <div className="mx-4 mt-8 rounded-lg px-4 py-6">
            <p className="typography-ui-label font-medium">{t('gitlabRuns.page.error.title')}</p>
            <p className="mt-1 typography-meta text-muted-foreground">{t('gitlabRuns.page.error.detail')}</p>
          </div>
        ) : filteredOut ? (
          <p className="px-3 py-6 typography-meta text-muted-foreground">{t('gitlabRuns.filter.empty')}</p>
        ) : crossTab ? (
          <div className="px-3 py-6">
            <button
              type="button"
              onClick={() => selectTab(crossTab)}
              className="rounded-md px-1.5 py-1 typography-meta text-[var(--primary-text)] hover:bg-[var(--surface-subtle)] hover:underline"
            >
              {t('gitlabRuns.filter.elsewhere', {
                tab: t(crossTab === 'history' ? 'gitlabRuns.workbench.tab.history' : 'gitlabRuns.workbench.tab.workbench'),
              })}
            </button>
          </div>
        ) : tab === 'history' ? (
          <HistoryTab
            runs={visible}
            historyVisible={historyVisible}
            filter={historyFilter}
            onFilterChange={setHistoryFilter}
            showProject={scopeGlobal}
            selectedKey={selectedKey}
            projects={projects}
            matchedSessionOf={matchedSessions}
            onSelect={select}
          />
        ) : allRuns.length === 0 ? (
          <div className="mx-4 mt-8 rounded-lg px-4 py-6">
            {automation?.enabled === false ? (
              <>
                <p className="typography-ui-label font-medium">{t('gitlabRuns.workbench.automationOff')}</p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Button size="sm" className="h-9 md:h-7" onClick={() => openSettings(project?.id ?? null)}>
                    {t('gitlabRuns.workbench.openSettings')}
                  </Button>
                </div>
              </>
            ) : (
              <>
                <p className="typography-ui-label font-medium">{t('gitlabRuns.page.empty.title')}</p>
                <p className="mt-1 typography-meta text-muted-foreground">{t('gitlabRuns.page.empty.description')}</p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Button size="sm" className="h-9 md:h-7" onClick={bindAccount}>{t('gitlabRuns.workbench.bindAccount')}</Button>
                  <Button size="sm" variant="outline" className="h-9 md:h-7" onClick={() => openSettings(project?.id ?? null)}>
                    {t('gitlabRuns.workbench.openSettings')}
                  </Button>
                </div>
              </>
            )}
          </div>
        ) : (
          <RunList
            runs={workbenchRuns}
            now={now}
            showProject={scopeGlobal}
            projectLabelOf={labelOf}
            matchedSessionOf={matchedSessions}
            selectedKey={selectedKey}
            onSelect={select}
          />
        )}
      </div>
    </div>
  );

  const detail = selected ? (
    <RunDetailPane
      key={selected.key}
      run={selected}
      projectLabel={labelOf(selected)}
      runs={allRuns}
      projects={projects}
      tab={tab}
      onSelectTab={selectTab}
      accountCount={accountsFor(selected.origin).length}
      automationEnabled={scopeGlobal ? selected.automationEnabled : null}
      now={now}
      stacked={stacked}
      initialScrollTop={detailScrollByRun.get(selected.key) ?? 0}
      onScroll={(top) => detailScrollByRun.set(selected.key, top)}
      onBack={back}
      onIntent={onIntent}
      onBindAccount={bindAccount}
      onOpenSession={(sessionId, title) => openSession(selected, sessionId, title)}
      onOpenSettings={() => openSettings(selected.projectEntryId ?? null)}
      removedSessionIds={removedSessionIds}
      onSessionRemoved={onSessionRemoved}
    />
  ) : (
    <div className="flex h-full items-center justify-center px-6">
      <p className="typography-meta text-muted-foreground">{t('gitlabRuns.workbench.detail.empty')}</p>
    </div>
  );

  return (
    <div ref={containerRef} onKeyDown={onPageKeyDown} className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      <WorkbenchHeader
        scope={scopeGlobal ? 'global' : 'project'}
        projectLabel={scopeGlobal ? '' : projectLabelOf(project)}
        canUseProject={Boolean(project ?? lastProjectId)}
        projectScopeId={project?.id ?? lastProjectId}
        onScopeChange={(next) => useUIStore.getState().setAutomationWorkbenchScope(next)}
        updatedLabel={updatedLabel}
        dispatchLabel={dispatchLabel}
        stale={stale}
        dispatchStale={dispatchStale}
        onRefresh={refresh}
        onClose={close}
        showGlobalHint={scopeGlobal}
        onOpenSettings={() => openSettings(project?.id ?? null)}
      />
      <div className="pt-2">
        {banners}
      </div>
      <div className="flex min-h-0 flex-1">
        {listColumn}
        {stacked ? (
          selected ? <div className="flex min-h-0 flex-1 flex-col">{detail}</div> : null
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">{detail}</div>
        )}
      </div>
      {dialog}
    </div>
  );
};

export const AutomationWorkbench: React.FC = () => {
  const { t } = useI18n();
  const pageProjectId = useUIStore((state) => state.gitlabRunsPageProjectId);
  const projects = useProjectsStore((state) => state.projects);
  const scope = pageProjectId ?? '__all__';
  const project = scope === '__all__' ? null : (projects.find((entry) => entry.id === scope) ?? null);
  const close = () => useUIStore.getState().closeAutomationWorkbench({ clearMemory: true });

  // A scope naming a project that no longer exists is not "all projects": the
  // body would read the whole ledger under the wrong name.
  if (scope !== '__all__' && !project) {
    return (
      <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
        <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-edge-muted px-4 pb-2 pt-4">
          <h1 className="typography-ui-label font-medium">{t('gitlabRuns.page.title')}</h1>
          <div className="ms-auto">
            <Button size="sm" variant="ghost" className="h-9 md:h-7" onClick={close} aria-label={t('gitlabRuns.page.close')}>
              {t('gitlabRuns.page.close')}
            </Button>
          </div>
        </header>
        <div className="px-4 py-8">
            <p className="typography-ui-label font-medium">{t('gitlabRuns.workbench.projectGone')}</p>
        </div>
      </div>
    );
  }

  return <WorkbenchBody key={scope} scope={scope} project={project} projects={projects} />;
};
