import { errorMessage } from './dispatch-support.js';
import type { RunEntry } from './ledger.js';
import { PHASES } from './machine.js';
import { buildDiffReportPrompt } from './stage-prompts.js';
import { clearDiffReport, collectDiffReport } from './report.js';
import { readSessionResult, sessionFailed, sessionFinished } from './session-read.js';
import type { ClientLike } from './session-read.js';
import type { DispatchContext } from './dispatcher.js';

export interface ReportStageDeps {
  warn: <Value>(message: string, error?: Value) => void;
  transition: (run: RunEntry, to: string, patch?: Partial<RunEntry>) => Promise<RunEntry>;
  ensureWorktree: (run: RunEntry, context: DispatchContext) => Promise<RunEntry>;
  startSession: (run: RunEntry, context: DispatchContext, stage: string) => Promise<RunEntry>;
  sessionClient: (run: RunEntry) => ClientLike;
  artifactRootFor: () => Promise<string | null>;
  attachmentsDirectoryFor: (input: {
    artifactRoot?: string | null | undefined;
    projectPath: string;
    iid: number;
  }) => string | null;
}

export const buildReportPrompt = (run: RunEntry, context: DispatchContext): string => buildDiffReportPrompt({
  iid: run.iid,
  projectPath: run.worktreePath ?? '',
  baseRef: `${context.primaryRemote}/${run.targetBranch}`,
  branch: run.branch ?? '',
  targetBranch: run.targetBranch ?? '',
});

export const createReportStage = (deps: ReportStageDeps) => {
  const {
    warn, transition, ensureWorktree, startSession, sessionClient, artifactRootFor, attachmentsDirectoryFor,
  } = deps;

  const finishReport = async (run: RunEntry, context: DispatchContext, reason: string | null): Promise<RunEntry> => {
    let diffReportName: string | null = null;
    let diffReportUrl: string | null = null;
    let diffReportError: string | null = reason;
    if (!reason) {
      try {
        const artifactRoot = await artifactRootFor();
        const directory = attachmentsDirectoryFor({
          artifactRoot, projectPath: run.projectPath ?? '', iid: run.iid,
        });
        const report = await collectDiffReport({ worktreePath: run.worktreePath, attachmentsDirectory: directory });
        if (!report) {
          diffReportError = '没有找到 .oil-diff/index.html，改动汇报页未生成';
        } else {
          diffReportName = report.name;
          try {
            const uploaded = await context.api.uploadProjectFile(run.projectId, report.name, report.content);
            const path = uploaded.url;
            diffReportUrl = path.startsWith('http') ? path : `${String(context.instance ?? '').replace(/\/+$/, '')}${path}`;
          } catch (error) {
            warn(`[gitlab-issues] diff report upload failed for #${run.iid}:`, error);
            diffReportError = `改动汇报页已本地留档，但上传 GitLab 失败：${errorMessage(error)}`;
          }
        }
      } catch (error) {
        warn(`[gitlab-issues] diff report collection failed for #${run.iid}:`, error);
        diffReportError = `改动汇报页收集失败：${errorMessage(error)}`;
      }
    }
    if (diffReportError) warn(`[gitlab-issues] ${diffReportError} (#${run.iid})`);
    return transition(run, PHASES.VERIFYING, {
      sessionId: null, diffReportName, diffReportUrl, diffReportError,
    });
  };

  const handleReporting = async (run: RunEntry, context: DispatchContext): Promise<RunEntry> => {
    if (!context.config.diffReport) return finishReport(run, context, '项目未启用改动汇报页');
    if (!run.sessionId) {
      const prepared = run.worktreePath ? run : await ensureWorktree(run, context);
      if (prepared.phase === PHASES.BLOCKED) return prepared;
      await clearDiffReport(prepared.worktreePath);
      return startSession(prepared, context, 'report');
    }
    const result = await readSessionResult(sessionClient(run), run.sessionId);
    if (sessionFailed(run, result)) {
      return finishReport(run, context, '改动汇报会话失败，汇报页未生成');
    }
    if (!sessionFinished(run, result)) return run;
    return finishReport(run, context, null);
  };

  return { handleReporting };
};
