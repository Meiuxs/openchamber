export interface GitlabProjectIssueFields {
  /** Branch prefix for automated GitLab issue branches; defaults to openchamber/. */
  gitlabIssueBranchPrefix?: string;
  /** Credential id of the GitLab bot account used for comments and labels. */
  gitlabIssueBotAccountId?: string;
  /** Implementing-phase timeout in minutes; defaults to 30. */
  gitlabIssueTimeoutMinutes?: number;
  /** Model for the pre-push review session, `provider/model`; defaults to the project model. */
  gitlabIssueReviewModel?: string;
  /** Variant for the review model; defaults to the project variant. */
  gitlabIssueReviewVariant?: string;
  /** OpenCode agent id the review session runs as; defaults to the project default agent. */
  gitlabIssueReviewAgent?: string;
  /** A passing first review is checked again by an independent blind review; absent means on. */
  gitlabIssueSecondReview?: boolean;
  /** Issues judged "not an issue" are closed automatically; absent means on. */
  gitlabIssueAutoCloseNotAnIssue?: boolean;
  /** Command the server runs in the automation workspace before pushing; a non-zero exit pauses the run. */
  gitlabIssueVerifyCommand?: string;
  gitlabIssueReviewRules?: string;
  gitlabIssueSensitivePaths?: string;
  gitlabIssueSimpleMaxFiles?: number;
  gitlabIssueSimpleMaxLines?: number;
  gitlabIssueComplexMinFiles?: number;
  gitlabIssueComplexMinLines?: number;
  gitlabIssueReviewParallel?: boolean;
  gitlabIssueReviewLegacy?: boolean;
  gitlabIssueDiffReport?: boolean;
  /** Description templates offered when filing a GitLab issue. */
  gitlabIssueTemplates?: Array<{
    id: string;
    name: string;
    kind: 'bug' | 'feature' | null;
    body: string;
  }>;
}
