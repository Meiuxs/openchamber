# Fork deltas in upstream-owned files

This is the working inventory for `fork-layering`. It records what the fork still changes
inside files that `upstream/main` owns, and what has already been moved behind a seam.
Print the raw inventory at any time:

```
node scripts/fork-deltas.mjs            # footprint per upstream-owned file
node scripts/fork-deltas.mjs --min 10   # only files at or above a size
node scripts/fork-deltas.mjs --check    # fail on unrecorded growth in this change
```

`--check` runs inside `bun run check:changed`. It inspects only the files the change
touches: a file that exists in `upstream/main`, is edited by at least five lines, keeps a
fork footprint of at least ten lines, and is not named in this file fails the check. The
legacy backlog is not inspected, so this file never needs a bulk cleanup. Markdown, tests,
and the raw footprint print stay out of the check.

Only files whose path exists in `upstream/main` can conflict. A file that is fork-only is
fork-owned and needs no seam.

## Dispositions

- **Seamed** — fork logic lives in a fork module; the upstream file keeps an import plus a
  call/spread. Done when the remaining delta is only those lines.
- **Integration point** — the delta is a call site, one changed expression, or a type
  re-export that cannot move without editing many upstream importers. Leave it.
- **Type contract** — extra optional fields or result shapes on an upstream interface.
  Leave them: moving a field out of an interface means changing the upstream declaration
  line and every structural duplicate, which costs more than it saves.
- **Upstream modification** — the fork changed upstream control flow in a way that has no
  extension point. Leave it and record why; a rewrite would duplicate upstream logic.
- **Docs/tests** — module `DOCUMENTATION.md`, `.mdx`, and `*.test.*` edits. Low conflict
  cost; move a fork-only test next to its fork module only when the test is entirely fork
  feature coverage.

## Seamed so far

| File | Upstream delta after | Fork module |
|---|---|---|
| `packages/web/server/runtime.ts` | 91+/31- | `packages/web/server/lib/fork/runtime.ts` (also registers dbhub gateway routes and plugin entries) |
| `packages/web/server/lib/server-frame/feature-routes-runtime.ts` | 30+/0- | `lib/fork/routes.ts` (databases and branch comparison), `lib/fork/source-control-cache.ts`, `lib/fork/gitlab-issue-runtime.ts` |
| `packages/web/server/lib/opencode/managed-config-file.ts` | 3+/0- | `lib/fork/dbhub-permissions.ts` (appends managed ask rules for dbhub tools) |
| `packages/web/server/lib/routing/runtime.ts` | 2+/0- | `lib/fork/dbhub-permissions.ts` (dbhub actions always ask, bypassing the safety classifier) |
| `packages/web/server/lib/routing/contracts.ts` | 1+/1- | Type contract: `HookPermissionVerdict.reason` adds `dbhub` |
| `packages/web/server/lib/permission-auto-accept/hook.ts` | 2+/1- | `lib/fork/dbhub-permissions.ts` (`dbhubPermissionHookPrelude` forces dbhub approval actions to ask unless session mode is auto) |
| `packages/web/server/lib/session-knowledge/runtime.ts` | 8+/1- | Integration point: appends `readDbhubPolicyText(directory, sessionId, env)` to the extensions instruction entry |
| `packages/web/server/lib/opencode/mcp.ts` | 22+/6- | `lib/fork/managed-mcp.ts` (five call points) |
| `packages/web/server/lib/settings/settings-normalization-runtime.ts` | 17+/0- | `lib/fork/settings-normalization.ts` |
| `packages/web/server/lib/settings/settings-reconciliation.ts` | 2+/1- | `lib/fork/managed-plugin-settings.ts` |
| `packages/web/server/lib/npm/npm-registry-config.ts` | 13+/0- | `lib/fork/npm-registry-info.ts` |
| `packages/web/server/lib/skills-catalog/source.ts` | 13+/12- | `lib/fork/skill-repo-transport.ts` |
| `packages/web/server/lib/small-model/index.ts` | 5+/5- | `lib/fork/small-model-session.ts` |
| `packages/ui/src/components/chat/composer/input/useComposerSubmission.ts` | 42+/39- | `input/fork/composerSubmissionFork.ts`, `lib/db-bindings/composerBinding.ts` |
| `packages/ui/src/components/chat/composer/ui/ComposerFooter.tsx` | 24+/0- | `ui/fork/ComposerFooterFork.tsx` |
| `packages/ui/src/components/chat/FileMentionAutocomplete.tsx` | 48+/90- | `fork/mentionPopupFork.tsx`, `fork/mentionPopupModel.ts`, `hooks/useMentionRootFiles.ts` |
| `packages/ui/src/components/chat/sessionMentionResults.ts` | 3+/1- | `fork/recentSessionMentions.ts` (empty-query recent sessions) |
| `packages/ui/src/components/chat/engine/native/assistant/assistantFooter.tsx` | 12+/107- | `engine/native/assistant/fork/changedFileChips.ts` |
| `packages/ui/src/components/chat/message/body/TurnChangedFilePills.tsx` | 8+/131- | `message/body/fork/changedFilesCard.tsx` (import and call), `turnFileInlineDiff.ts` (barrel), `turnFileInlineDiffPanel.tsx`, `turnFileExpansion.tsx`, `turnFilePatchHelpers.ts` |
| `packages/ui/src/components/chat/hooks/useTurnRecords.ts` | 8+/1- | `packages/ui/src/hooks/fork/useTurnDiffBackfill.ts`, `lib/turns/turnDiffBackfill.ts` (per-view backfill hook; one option and one call remain) |
| `packages/ui/src/components/chat/lib/turns/liveActivitySummary.ts` | 47+/13- | Upstream modification: single-call tool patch retention and first-touch order through renames interleave with the upstream tool aggregation loop |
| `packages/ui/src/components/chat/lib/turns/types.ts` | 4+/0- | Type contract: optional `turnUsage` on `TurnGroupingContext`, typed from `fork/turn-usage/turnUsage.ts` |
| `packages/ui/src/components/chat/timeline/turnMessageRows.ts` | 3+/0- | `fork/turn-usage/turnUsage.ts` (one aggregate call in `groupingBase`) |
| `packages/ui/src/components/chat/message/body/AssistantTurnFooter.tsx` | 4+/0- | `fork/turn-usage/TurnUsagePanel.tsx` (the pill before the duration) |
| `packages/ui/src/components/chat/engine/native/assistant/assistantFacts.tsx` | 7+/2- | `fork/turn-usage/nativeTurnUsage.ts` (factory, sync, dispose) |
| `packages/ui/src/components/chat/engine/native/assistant/assistantMessage.tsx` | 1+/1- | Integration point: passes the turn into `facts.update`; the fork call lives in `assistantFacts.tsx` |
| `packages/ui/src/components/chat/work-status/WorkStatusContextSection.tsx` | 6+/5- | `lib/trackers/fork/linkedTrackerLook.ts` |
| `packages/ui/src/components/chat/work-status/WorkStatusPrimaryGroup.tsx` | 31+/78- | `components/chat/work-status/fork/` (branch comparison, worktree binding, changed-file list, recent commits, change-request row and its own binding-backed status load, project heading actions and the freshness note) |
| `packages/ui/src/components/views/git/UnifiedReviewScopeView.tsx` | 4+/0- | `lib/work-status/fork/useCommitFocus.ts`, `lib/work-status/fork/commitFocus.ts` (a recent-commit click focuses that commit in the panel) |
| `packages/ui/src/components/views/TerminalView.tsx` | 7+/12- | `components/views/fork/terminalSelectionFork.ts` (whole-output attach and copy actions) |
| `packages/ui/src/stores/ui/navigationActions.ts` | 10+/3- | `stores/ui/fork/navigationActionsFork.ts` (fork action keys/implementations and `createForkNavigationSet`, which clears `gitlabRunsPageProjectId` on surface transitions) |
| `packages/ui/src/components/chat/composer/submit/slashCommands.ts` | 5+/0- | `submit/fork/slashCommandsFork.ts` |
| `packages/ui/src/lib/settings/registry.ts` | 11+/128- | `settings/forkRegistry.ts`, `settings/field.ts` |
| `packages/ui/src/lib/settings/parsers.ts` | 3+/1- | `settings/forkParsers.ts`, `settings/forkProjectSettings.ts` |
| `packages/ui/src/lib/settings/search.ts` | 5+/0- | `settings/forkSearchItems.ts` |
| `packages/ui/src/lib/magicPrompts.ts` | 10+/1- | `magicPromptsFork.ts` |
| `packages/ui/src/lib/opencode/events.ts` | 5+/41- | `lib/opencode/fork/eventsFork.ts` (fork sync event union, ephemeral-generation filter wrapper, and the extracted `SessionPatch`/`MessagePatch`/`ToolTransition` declarations that keep this over-800-line upstream file under the size gate) |
| `packages/ui/src/lib/opencode/client.ts` | 23+/17- | `lib/ocr/clientOcr.ts` (OCR request), `lib/opencode/fork/sessionPageFork.ts` (ephemeral session filtering and hidden count) |
| `packages/ui/src/lib/router/parseRoute.ts` | 18+/0- | `lib/router/referenceLink.ts` (existing) |
| `packages/ui/src/sync/model-attachment-paths.ts` | 28+/5- | `lib/ocr/attachmentOcr.ts` |
| `packages/ui/src/components/sections/openchamber/ChatSettings.tsx` | 3+/0- | `sections/openchamber/fork/ChatImageOcrSection.tsx` |
| `packages/ui/src/components/sections/openchamber/AboutSettings.tsx` | 3+/0- | `sections/openchamber/fork/AboutDiagnosticsSection.tsx` |
| `packages/ui/src/components/sections/openchamber/GitSettings.tsx` | 0 | `sections/openchamber/fork/GitForkSections.tsx`, rendered by `OpenChamberPage` and `GitPage` |
| `packages/ui/src/components/sections/openchamber/OpenChamberPage.tsx` | 16+/1- | `sections/openchamber/fork/GitForkSections.tsx`, `sections/openchamber/fork/WorktreeLocationSection.tsx`, `sections/openchamber/fork/ChatImageOcrSection.tsx`, `sections/openchamber/fork/AboutDiagnosticsSection.tsx` (fork sections and one conditional) |
| `packages/ui/src/components/sections/openchamber/SourceControlAccountList.tsx` | 6+/113- | `sections/openchamber/fork/SourceControlAccountListFork.tsx` (fork replaces the whole component; the upstream file is the wrapper) |
| `packages/ui/src/lib/i18n/messages/*.ts` (17 locales) | 3-5+/1-4- | `fork.i18n.ts` aggregates all `*.i18n.ts` fragments into one import and one `...forkI18n['<locale>']` spread per dictionary (gl 5+/4-, it 4+/2-, en 3+/2-). en drops the closing `as const` so the declaration emit stays under TypeScript's type-size limit, leaving values as `string` while `I18nKey` stays the literal key union |
| `packages/web/server/lib/guests/clone.ts` | 43+/11- | `lib/fork/guest-clone-trust.ts` |
| `packages/web/server/lib/guests/service.ts` | 21+/16- | `lib/fork/guest-service-fork.ts` |
| `packages/web/server/lib/git/service.ts` | 104+/56- | `lib/fork/git-status-cache.ts`, `lib/fork/git-worktree-dependencies.ts`, `lib/fork/git-worktree-process.ts`, `lib/fork/git-rebase-conflict.ts`, `lib/fork/git-compat.ts`, `lib/fork/git-stash-files.ts`, `lib/fork/worktree-location.ts` |
| `packages/vscode/src/gitService.ts` | 22+/30- | `lib/fork/git-stash-files.ts` (stash counts), `lib/fork/worktree-location.ts` (worktree folder settings) |
| `packages/vscode/src/skillsCatalog.ts` | 17+/11- | Upstream modification: Git 2.20 sparse-checkout fallback and injectable `gitRunner` for legacy-Git tests; the fallback cannot move out of the clone checkout flow |
| `packages/ui/src/components/references/ReferencePreview.tsx` | 59+/35- | `references/fork/trackerPreview.ts`, `references/fork/trackerPreviewParts.tsx`, `references/fork/ChangeSummary.tsx` |
| `packages/ui/src/components/references/useAttachReferences.ts` | 5+/22- | `references/fork/referenceResolveDeps.ts`, `references/fork/nestedRepositories.ts` |
| `packages/ui/src/components/references/ReferencePickerDialog.tsx` | 23+/6- | `references/fork/useNestedReferenceScope.tsx`, `references/fork/ReferenceAcrossForkNote.tsx`, `references/fork/repositoryScope.ts` |
| `packages/ui/src/components/references/resolveComposerReferences.ts` | 36+/8- | `references/fork/referenceLinkContext.ts` |
| `packages/ui/src/components/references/referenceSources.ts` | 24+/16- | `references/fork/nestedRepositories.ts` (container and facet threading remains) |
| `packages/ui/src/components/references/useReferenceBrowser.ts` | 24+/1- | `references/fork/trackerFilters.ts` (preview container and the `branchWriteAllowed` re-export remain) |
| `packages/ui/src/components/references/referencePickerItems.ts` | 9+/7- | `references/fork/repositoryScope.ts` (the filter's `feature` field and the state-label spread remain) |
| `packages/ui/src/components/references/ReferenceBrowser.tsx` | 8+/3- | `references/fork/trackerFilters.ts` (the across empty-text key remains) |
| `packages/ui/src/components/references/CollapsedBody.tsx` | 5+/1- | `references/fork/referenceBodyLinks.ts` |
| `packages/ui/src/components/references/listBackedReferences.ts` | 3+/2- | `references/fork/referenceDetail.ts` |
| `packages/ui/src/components/references/ReferencePickerRow.tsx` | 2+/0- | `references/fork/TrackerBlockedMarker.tsx` |
| `packages/ui/src/components/references/TrackerItemMeta.tsx` | 0 | reverted; its field rows live in `references/fork/trackerPreviewParts.tsx` |
| `scripts/perf/cdp.mjs` | 3+/16- | `scripts/lib/loopback-port.mjs` (waits for the closed probe listener to stop accepting connections, so a delayed WSL socket release cannot make `startFixture` see the dying listener as a running fixture) |
| `packages/ui/src/components/chat/composer/input/ComposerSessionRows.tsx` | 2+/0- | `components/chat/RateGateWaitingRow` (one import and one render inside the session rows) |
| `packages/ui/src/components/references/CopyReferenceLinkButton.tsx` | 4+/1- | Integration point: optional `label` so the fork's tracker preview can name the in-app link copy |
| `packages/web/server/lib/git/working-tree-range-diff.ts` | 2+/2- | `lib/fork/git-compat.ts` (`addUntrackedPathsIntentToAdd` keeps the temporary-index add on Git 2.20) |
| `packages/web/server/lib/skills-catalog/git.ts` | 4+/3- | Integration point: optional `gitRunner` injection on `cloneRepo` for legacy-Git tests |
| `packages/ui/src/lib/ghostty/core.ts` | 13+/0- | Upstream modification: restores `selectAll()` (removed upstream as unused) for the fork's whole-buffer terminal actions; the bundled wasm still exports `ghostty_terminal_select_all` |
| `packages/vscode/src/bridge-git-generation-model.ts` | 48+/15- | Upstream modification: keeps the payload/request model precedence (`explicitBridgeGitGenerationModel`) and payload `zenModel` fallback that upstream removed; the fork's SCM generation tests rely on it |

`packages/docs/content/docs/**/security.mdx` (12 locales) carries only `openchamber-fork:security:<slot>` markers around fork sections; `node scripts/docs/sync-fork-sections.mjs` generates them from the single source `packages/docs/fork/security-sections.json` and `--check` fails on drift. Docs/tests.

`registry.ts` keeps a deliberate relocation (`field.ts`); `parseRoute.ts` keeps only the
`reference` route parameter and its parse; the rest of its old delta was fork-added comments
that the repository's `no-comments` rule rejects anyway.

Three deltas above are deliberate residues, not missed seams:

- `useComposerSubmission.ts` calls `keepsComposerDraft(options)` at eleven points in the
  send flow. The option is fork-owned, but each condition interleaves with upstream control
  flow, so removing the calls would mean rewriting the flow. Keep the accessor call.
- `assistantFooter.tsx` and `TurnChangedFilePills.tsx` hold one import and one call each. The
  changed-files card, its rows and its `data-changed-files-more` overflow button live in
  `engine/native/assistant/fork/changedFileChips.ts` and
  `message/body/fork/changedFilesCard.tsx`, which the changed-file parity test compares.
- `feature-routes-runtime.ts` passes one extra `listConfiguredProjects` argument into
  `registerSourceControlRoutes`; it is an upstream call site, not fork logic.

## Next candidates

Server, private features with self-contained blocks:

- `lib/gitlab/resources.ts` (174+/74-) — the fork-only `lib/gitlab/*` imports and the
  version-gate helpers (`legacyDiscussionPosition`, `supportsThreadPermissions`) are
  already seamed in `lib/gitlab/legacy-reviews.ts`; what remains is upstream modification.
  The two local gates (`supportsDraftReview`, `supportsChangeRequestVerdict`) are four-line
  closures over the service's `client` and stay inline: moving them would thread client and
  version through every call site.
- `lib/trackers/routes.ts` (140+/7-) — upstream modification: the fork changes handler
  signatures (descriptor-aware item reads, container/project queries) and adds routes, so
  there is no block to lift without reimplementing the handlers.
- `lib/fs/routes.ts` (102+/3-) — the fork's "open with application" routes and the
  git-directory scan-depth option. Candidate: lift the routes into
  `lib/fork/fs-open-with-routes.ts` together with their two spawn helpers, if a later pass
  can carry the closure values (`spawn`, `resolveWorkspaceTarget`) as parameters.
- `lib/git/service.ts` (91+/46-) — status caching, the shared-dependency link, worktree
  spawn, untracked intent-to-add batching, and the active-rebase head are seamed (table
  above). What remains is deliberate: the Git 2.20 argument compatibility changes are
  one-line substitutions inside upstream functions (`resolveRepositoryGitPaths`,
  `getRangeFileVersions`, `canonicalizeWorktreeState`, `commitShowArgs`, `getLog`, the
  working-tree range index pass), `reuseNodeModules` is threaded through upstream's
  worktree signatures, and a few inline compatibility guards keep upstream control flow.
  Revert and unstage keep their `checkout`/`reset` fallback next to
  `git.raw(['restore', ...])`: simple-git reaches the compatibility layer through
  `spawnGit` only under Node, and Bun cannot install that loader hook, so the fallback is
  what runs there on Git 2.20. The files added after the JS→TS migration carry the same kind
  of one-line substitutions: `task-title-session.ts` and `git/worktree-registry.ts` resolve
  the common directory themselves, `nodes/satellites-git.ts` calls the compatibility layer
  for its fetch, and `machine-work/intake.ts`, `refresh-remote-ref.ts`,
  `lfs-publication-scan.ts`, and `transport-config.ts` hand their commands to the layer or
  keep the older form where removing the option would change meaning.
  `node-self/project-files.ts`, `project-identity/git-probe.ts`,
  `worktree-archive-submodules.ts`, and `machine-work/move-session.ts` drop
  `--path-format=absolute`. `scripts/check-git-compat.mjs`, part of `bun run check:changed`,
  scans the server and the VS Code Git callers and fails when a new call site uses a Git
  2.21+ token without a recorded fallback;
  `bun run check:git-2.20` replays the host paths through a shim that rejects those tokens.
  `lib/git/working-tree-range-diff.ts` (added upstream this merge) gets the same
  `addUntrackedPathsIntentToAdd` substitution for its temporary-index add, and
  `lib/skills-catalog/git.ts` keeps the injectable `gitRunner` that
  `lib/skills-catalog/install.ts` threads through for legacy-Git tests.
  `lib/guests/clone.ts` (43+/11-) keeps only the open-mode validation and the
  `trust.mode === 'open'` branch; `lib/guests/service.ts` (21+/16-) keeps the
  `extraEnv` type contract and the one call into `guest-service-fork.ts`.
- `lib/enterprise-mode.ts` (238+/9-) — the intranet policy schema. Upstream modification: the
  policy type and loader are the extension point; moving fields out would fork the loader.
- `lib/settings/settings-helpers.ts` (56+/41-) — the settings-key unions already live in the
  fork-only `settings-keys.ts`, and the fork sanitizers in fork-only `settings-ocr.ts` /
  `settings-repository.ts` / `managed-plugin-settings.ts`. What remains in the upstream file
  is the merging itself (one call per fork section inside `sanitizeSettings`), which is an
  integration point: the merge order is part of upstream's function.
- `packages/vscode/src/bridge-git-special-runtime.ts` (71+) — upstream modification: when
  a provider refuses `/api/experimental/generate/text` with 401 the fork retries through
  an ephemeral OpenCode session, marks it `metadata.openchamber.kind =
  'ephemeral-generation'` and removes it in `finally` with its own timeout. Upstream
  removed that fallback this merge; the fork keeps it for intranet providers.

UI, fork features with self-contained blocks:

- `components/session/sidebar/pages/useSidebarPages.ts` (8) — the fork's
  automation-runs sidebar entry and its one toggle call into the existing store
  action. Integration point: the entry has no upstream equivalent to extend.
- `components/sourceBoard/*` (324+170+118+89) — fork board features inside upstream files.
- `stores/useProjectsStore.ts` (142) — state additions: the store adds fork project
  fields to the store shape, a type contract with its actions alongside.
- `sync/event-reducer.ts` — core protocol changes. Treat as upstream modification until a
  dedicated review proves an extension point. `stores/ui/navigationActions.ts` (10+/3-),
  `lib/opencode/client.ts` (23+/17-), and `lib/opencode/events.ts` (5+/41-) are seamed
  (table above); the client still carries upstream-side OCR method plumbing and request
  form-controls that stay as upstream modifications.

## Known non-extractable

- Type contracts: `lib/trackers/types.ts`, `lib/trackers/tracker-contract.d.ts`,
  `stores/ui/types.ts`, `lib/api/types.ts` (the fork project fields `ProjectEntry` carries).
- Generated settings registries: `packages/web/server/lib/settings/settings-registry.json`,
  `packages/vscode/src/settings-registry.json`. They are output of
  `bun run settings-registry:generate`; fork fields arrive with the registry itself, so they
  are regenerated rather than seamed.
- Module `DOCUMENTATION.md` and `packages/docs/**` edits: documentation, cheap to merge.
- `scripts/check-changed.mjs` — the fork extends the pre-commit gate with the anti-slop
  ratchet, the fork-layering step, and the Git 2.20 compatibility check; a gate runs inside
  the gate's own flow, so this is an upstream modification rather than a seam.
- `scripts/check-git-compat.mjs`, `scripts/check-git-compat.test.mjs`,
  `scripts/git-2.20-compat/**` — fork-only compatibility gate and its shim; no upstream
  path exists.
- `scripts/delivery/*`, `tools/corpctl/**`, `packages/extensions/codegraph/**`,
  `packages/web/server/lib/{codegraph,gitlab-issues,rate-gate,db,ocr,local}/**` — fork-owned
  or fork-only files; no seam needed.
- `packages/electron/main.mjs` (32+/1-) — the intranet log level read at startup, the
  `desktop_set_log_level` and `desktop_get_diagnostics` IPC handlers, and the
  `initialStartup` wait before revealing the window. Upstream modification: the handlers
  are wired into the same `handleInvoke` switch as the rest of the desktop commands, so
  there is no seam to call through; a merge takes upstream's file and re-applies these
  three blocks by hand.
- `scripts/verify/zones/chat.json` (18+/2-) — the scenario and copy for the fork's
  changed-files card. Docs/tests: a verification spec, cheap to merge.
- `scripts/verify/zones/composer.json` (13+) — the `mention-root` scenario for the fork's
  mention popup root listing. Docs/tests: a verification spec, cheap to merge.
- `packages/ui/src/components/chat/sessionMentionResults.test.ts` (10+/3-) — expectations
  for the fork's empty-query recent-session list; the query path's assertions are
  unchanged. Docs/tests: cheap to merge.

## Baseline when validating

`packages/ui` type-check has 21 errors in six native/Capacitor files (the two Capacitor
packages do not link on this machine); `bun test packages/ui/src/lib/i18n` has four
pre-existing failures (`first-party-integrations`, `reference-picker`, `source-board`,
`workbench-terms`); `server/lib/opencode/mcp-folder-config.test.js` fails two cases because
the fork scopes a parent-folder MCP file as `user` where the upstream test expects
`project`; `server/lib/settings/settings-helpers.test.js` packs the package with `npm`,
which is not on PATH on this machine; `bun run lint` reports errors only in fork files
committed earlier (`server/lib/db/*`, `server/lib/git/status-cache.ts`,
`server/lib/gitlab-issues/dispatcher.ts`), so `check:changed` fails on lint until that
backlog is cleaned; `bunx knip` keeps its pre-existing unused-export/type counts and one
unused file (`components/chat/message/toolOutputDialogSvg.ts`). None is caused by a seam
extraction. UI tests must run through `node scripts/run-isolated-tests.mjs <dir>`; the
same files in one `bun test` process fail by shared singleton state (80 failures in
`components/references` alone, 0 when isolated).

Web server tests are mostly Vitest files and need `bunx vitest run <path>` from
`packages/web`; the isolated runner cannot start them (`imports neither bun:test nor
node:test`). On this Windows machine these environment failures are also part of the
baseline and are not code regressions: `server/lib/npm/npm-registry.test.js` (two cases
read the global `~/.npmrc`, which sets `registry=https://registry.npmmirror.com`),
`npm-registry-config.test.js` passes under Vitest, symlink and Unix-mode cases in
`guests/*`, `skills-catalog/*`, and `git/*` (`EPERM`, `0o600`, `\\.\nul`), `guests/persist`
(`python3` not on PATH), and `guests/session-events` (`vi.runAllTimersAsync` under the Bun
runner). The same Vitest command on `be2853c2a` (before the seam commit) and on
`f33897d43` (after it) reports identical counts — 36 failed files, 182 failed tests, 2820
passed, 167 skipped — so a red run there is the machine, not the change.
