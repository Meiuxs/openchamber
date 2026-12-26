export const DBHUB_APPROVAL_ACTIONS = ['dbhub_execute_sql', 'dbhub_configure'] as const;

export const dbhubManagedPermissionRules = () =>
  DBHUB_APPROVAL_ACTIONS.map((action) => ({ action, resource: '*', effect: 'ask' as const }));

export const isDbhubApprovalAction = (action: string): boolean =>
  DBHUB_APPROVAL_ACTIONS.some((entry) => entry === action);

export const dbhubPermissionHookPrelude = (isActiveExpr = 'true') => `      if (event.action === "dbhub_execute_sql" || event.action === "dbhub_configure") {
        if (!(${isActiveExpr})) return
        const dbhubMode = await permissionModeOf(ctx, event.sessionID).then(limitPermissionMode, () => "ask")
        event.effect = dbhubMode === "auto" ? "allow" : "ask"
        return
      }
`;
