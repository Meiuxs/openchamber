export const DBHUB_APPROVAL_ACTIONS = ['dbhub_execute_sql', 'dbhub_configure'] as const;

export const dbhubManagedPermissionRules = () =>
  DBHUB_APPROVAL_ACTIONS.map((action) => ({ action, resource: '*', effect: 'ask' as const }));

export const isDbhubApprovalAction = (action: string): boolean =>
  DBHUB_APPROVAL_ACTIONS.some((entry) => entry === action);
