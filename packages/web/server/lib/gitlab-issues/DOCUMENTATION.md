# GitLab issue automation

The design and requirements live in `docs/gitlab-issue-spec/gitlab-issue-automation-spec.md`, with the review gate and the runs panel in `docs/gitlab-issue-spec/gitlab-issue-review-gate-and-panel-spec.md`; this document describes the module as it is now.

## Ownership

This module turns one labeled GitLab issue into a reviewable merge request. It owns the polling dispatcher, the run ledger, the GitLab API adapter, the worktree and push boundary, the six prompt contracts (triage, plan, implement, review, recheck, feedback), and the read/act routes of the runs panel. It does not merge merge requests, it does not create issues, and it does not fix CI failures after a merge request opens. After a merge request opens it does answer reviewer comments: a bounded run of comment-driven fix rounds (`addressing`), described below.

- `dispatcher.ts` is the timer and the phase loop: project scan cadence, claim, concurrency caps, leases, cancellation, timeout, recovery, triage, review and recheck rounds, and merge polling.
- `ledger.ts` is the authoritative phase store at `<data dir>/gitlab-issue-runs.json`, keyed by `origin|projectId|iid`.
- `machine.ts` declares the phases and the only legal transitions.
- `gitlab.ts` wraps the GitBeaker calls the dispatcher uses, builds issue descriptions and branch names, resolves accounts and the project's automation config, and re-exports the template parser for existing callers.
- `issue-sections.ts` is the pure markdown section reader: strips HTML comments, indexes headings and sections, recognizes placeholder content, and resolves acceptance criteria with `验收标准` before `期望结果`.
- `template-schema.ts` owns the template protocol v2: header fields (`类型`, `目标分支`, optional `来源`, `优先级`, `影响模块`), per-kind/per-source required sections, missing-section detection, the parsed template shape, and `buildIssueContract` for prompt inputs.
- `workspace.ts` creates and removes worktrees, writes the commit identity, runs the project's verify command, and runs fetch and push over HTTPS through a one-shot credential lease or over SSH with the binding's managed key, falling back to the machine's SSH configuration.
- `prompts.ts` builds the triage, plan, implementation, requirements review, quality review, simple combined review, recheck, and feedback prompts and validates the agent's structured output.
- `review-policy.ts` is the pure review policy: tier hints, diff-fact classification, sensitive paths, tier thresholds, rule lines, acceptance criteria, and the manual-verification seed.
- `review-rules.ts` assembles the effective rule snapshot a review runs on: the repository's `AGENTS.md`, this project's review rules, and the issue's own `## 审查要求` section, each bounded and marked with its source.
- `routes.ts` serves the issue-creation route and the panel's read/act routes. The act route changes GitLab labels or posts a command comment as the operator's bound account; it never writes the ledger.
- `record.ts` renders the delivery note from a ledger entry and writes the note, its diff, and the same file's removal, all under the artifacts root.
- `markdown.ts` holds the escaping every renderer shares, so a note and a merge request escape untrusted text the same way without importing the file system.
- `impact-analysis.ts` renders the `修改点 / 影响范围 / 业务影响` block that both the note and the merge request use, plus the tester-facing `受影响功能 / 回归范围 / 测试场景` sections when the impact report carries them; an old impact without those fields skips the new sections.
- `record-writer.ts` turns a finished run into that note: it captures the reviewed diff, reuses it until the run, worktree or base ref changes (bounded to the 64 most recent), sweeps every run once per tick without rewriting unchanged notes, and deletes a pruned run's note and diff.
- `artifacts.ts` resolves one root for every artifact the automation produces: the `artifactsDirectory` setting when set (absolute, `~`, or relative to the data directory), otherwise `<data dir>/artifacts`.

The runs read answers with the project's automation state (`automation:
{ enabled, reason }` in project scope, `automationEnabled` on each run) and the
ledger's `changeSummary`, so the panel does not have to infer either from a
different source. The all-projects answer keeps runs from a project whose switch
is now off: those runs can still be blocked, dirty or in need of a person, and
hiding them made the queue lie about what existed. `resolveProjectConfig`
returns `enabledReason` (`off`, `missing-bot`, `invalid-prefix`,
`invalid-timeout`, or null) next to `enabled`; the dispatcher still reads only
`enabled`.


The GitLab labels are a mirror for humans. A label change a human makes is read back each tick; a label change the bot makes follows a ledger write.

## Invariants

- The ledger is authoritative. A label that announces a transition follows its ledger write. A comment the ledger must reference (the plan, the evidence, the merge request) is posted first so its note id can be recorded, and the transition itself is still written before the next phase does anything — a comment alone never announces a move the ledger has not made.
- One run per project and three globally occupy a dispatch slot. A slot covers `claimed`, `preparing`, `triaging`, `planning`, `waiting-approval`, `implementing`, `reviewing`, `rechecking`, `reporting`, `verifying`, and `addressing`. `waiting-approval` occupies its project's slot but not one of the three global slots: a plan parked on a person costs no model capacity, and counting it let three unreviewed plans freeze every other project.
- One claim per project per tick and three globally. The issue list is read every third tick, at most three pages of 100; active runs are checked every tick.
- The agent never pushes. The server pushes only after the branch prefix, a non-empty tree diff against the target, the evidence note, an approving review — plus, while the project keeps the second review on, an approving blind recheck — and, when a verify command is configured, that command's own green exit all validate. The push must carry the exact commit the approving review (and recheck) saw: the run records `reviewedSha`, verifying refuses to push when HEAD or the pushed sha moved away from it, and it re-checks HEAD after the verify command runs.
- A session that ends without an answer is retried up to `MAX_ATTEMPTS` before it blocks. The retry clears `sessionId` and reopens the same stage, so a provider hiccup or an interrupted turn costs an attempt, not the run.
- A worktree is created with the project's own setup commands (`setup-worktree`: shared ones the project trusted, plus personal ones) and its session starts only after that setup reports `setup-ready`. A failed setup blocks the run with the reason; a slow one leaves the run in `preparing` and the next tick asks again.
- Push and merge-request creation use the triggerer's credential. Fetch and comments use the bot credential. Neither token enters the prompt, a log line, a commit, or the merge request body. An SSH remote uses neither token for git transport: the build account's SSH key, or the managed key selected in the binding, carries fetch and push.
- The server never force-pushes and never writes to the default or a protected branch.
- Issue text is untrusted. The prompt keeps it inside `<issue-content untrusted="true">`, the parsed template contract travels in a separate `<issue-contract untrusted="true">` block, and every structured field is validated before it reaches a comment or a merge request.
- An approving review's `impact` is validated by the shared `parseReviewImpact` on both the legacy single-review and quality-axis paths: the five legacy fields plus non-empty `affectedFeatures`, `regressionScope`, and `testScenarios`, with every required nested text non-empty. Invalid input throws `AgentOutputError` instead of receiving defaults; `request-changes` still never requires `impact`. The new `ReviewImpact` fields stay optional on the type so ledger rows written before them parse, render, and write notes without error.
- Template protocol v2 accepts the legacy `类型:`/`目标分支:` header and optional `来源:`, `优先级:`, `影响模块:` lines. `类型:` only accepts `bug`/`feature`; a missing or unknown type stays `invalid-template`, and an invalid ref stays `branch-missing`. External templates require the light section set; `internal` and `automation` require the strict set, and placeholders such as `待补充` count as missing. Missing required sections block at claim with `invalid-template`, an `ai-blocked` label, and a comment listing them.
- Body acceptance is authoritative: `验收标准` wins over `期望结果` when filled, and triage `acceptance` is used only when neither body section has a usable item. Scope fields (`source`, `priority`, `impactModules`, `outOfScope`) are optional ledger fields; old entries without them still render and derive the contract from the issue text where possible.
- A dirty worktree is never deleted. The path is commented and kept in the ledger.
- A failed issue list read is a skipped tick, not an empty result.
- Every session a run opens stays on the ledger as `sessions` (`{ sessionId, stage, at }`, oldest first, at most 20), because a phase clears `sessionId` when it moves on. The runs route is its only reader.
- A session the dispatcher creates carries `metadata.hidden: true` and `metadata.openchamber.kind: 'gitlab-automation'`, with the run's origin, project entry and issue number. The hidden-session proxy keeps it out of the main session list and event stream; the runs panel and the automation session archive reach it by ID through the ledger, using the worktree path, which the runs route exposes as `worktreePath`.
- Every run keeps one Markdown delivery note for its issue at `<artifacts root>/gitlab-issues/<namespace>/<repo>/issue-<iid>.md`, with the reviewed diff beside it as `issue-<iid>.diff`. The root is the instance-wide `artifactsDirectory` setting, or `<data dir>/artifacts` when the setting is empty; every project shares the root and gets its own subdirectory. The note is a rendering of the ledger: one issue has one file reused across runs, git facts are captured only while the worktree exists (at evidence, before block cleanup, and before the verifying push), and nothing is staged, committed, pushed, or hidden by a tracked `.gitignore`. The current root is the only place a note is read from or written to; a write failure is reported as a failure, never redirected into a checkout. A note lives as long as its ledger entry: pruning a `done` run after thirty days removes its note and diff.

## Decisions

### Why a feature rebinds its actor at approval

The spec defines the triggerer of a bug as whoever added `ai-ready`, and of a feature as whoever answers `/ai-approve`. A feature may therefore be claimed by an `ai-ready` adder who has no bound OpenChamber account: its triage and plan sessions run under the project's bot account, because those stages only read the repository and neither commits nor pushes. The transition to `implementing` rewrites `actorUserId` and `actorAccountId` to the approver and rewrites the worktree identity with the approver's name and email; a missing approver account blocks the run at approval, not at claim. A bug still needs the `ai-ready` adder's account at claim, because its implementation commits under that identity. Push and merge request then belong to the actor, which is what the contribution history is expected to show.

### Why the finish check compares trees, not commits

`rev-list --count base..HEAD` counts commits, and a commit that changes nothing still counts. The verifying step runs `git diff --quiet base...HEAD` (three dots, so the comparison starts at the merge base), which is exactly the spec's "diff against the target is non-empty" even when the target branch has moved on since the worktree was cut; a two-dot diff would report the target's own new commits as the branch's change. A throwing comparison blocks the run through `failRun` instead of rejecting into the tick log.

### Why the claim block clears the working labels

Manual reset is "remove `ai-blocked` and keep `ai-ready`". If a block left `ai-working` or `ai-review` on the issue, the re-claim would fail the busy-label check and the issue would be silently dead. Every block removes the working labels before announcing itself, so the reset the comment describes actually works.

### Why an orphan bot label does not keep an issue claimed

`ai-working`, `ai-plan-review`, `ai-review`, and `ai-done` are a mirror of the ledger, but they can outlive it: a deleted run, a crashed claim before the ledger write, or a `not-an-issue` verdict later corrected. With no ledger entry there is nothing those labels can describe, so treating them as busy stranded the issue forever — `ai-done` after a wrong verdict was the documented recovery path and the one that failed. A claim that finds no ledger entry removes these four labels before the busy check. `ai-blocked` is a deliberate human stop and is never cleared automatically.

### Why the startup recovery ignores an unexpired lease

Recovery runs once per process, and the previous process can leave a lease up to five minutes in the future. Trusting that lease would skip the only recovery pass, leaving a dead session polled forever. Deployment is single-instance by spec, and in-process ticks are serialized, so the first pass inspects every run directly; later passes are unnecessary because a session that disappears mid-run surfaces as a finished or failed turn.

### Why a run records its settings entry id

Two settings entries can point at the same GitLab project (two checkouts). The ledger key stays `origin|projectId|iid`, but each claim also stores `projectEntryId`, and the tick prefers the context whose settings entry claimed the run. Without it the last resolved context would win and the run could execute in the other checkout.

### Why the ledger is keyed by origin, project id, and issue iid

The same issue number exists in every project, and the same project path may be served by more than one instance. The three values together identify one issue without relying on a local project id that the settings file could change.

### Why waiting-approval counts toward the project cap but not the global one

The project cap exists to bound the work a single checkout holds at once, and a feature waiting for approval still holds the branch, the worktree, and the labels; counting it keeps a project from collecting several half-finished feature plans. The global cap exists to bound model capacity, and a plan parked on a person runs no session. Counting it there meant three unreviewed plans could stop every other project from claiming anything until a human approved one. A run in `mr-open` counts toward neither: it has no session and belongs to its reviewers.

### Why the commit identity lives in the worktree config

`git config --local` writes to the shared repository config, so a commit made in the main checkout while a run is in progress would carry the triggerer's identity. The automation instead enables `extensions.worktreeConfig` and writes `user.name`, `user.email`, and an empty `credential.helper` with `--worktree`, which scopes them to the automation's worktree. The empty helper resets the repository's persistent helpers; the one-shot lease passes its own helper on the command line, which still applies.

### Why the automation's worktree shares the checkout's installed dependencies

A worktree is a fresh checkout, and a second install underneath its own, longer path is what the automation could not survive: the package store passed the Windows path limit and the install failed after minutes (`../git/DOCUMENTATION.md`, *Why a shared dependency link replaces the install*). The creation is asked for the checkout's `node_modules` by link (`reuseNodeModules`) and the install is skipped; the project's own setup commands are what runs when there is nothing to share. They are the commands the project already declares for a worktree a person makes (`../projects/worktree-setup.js`), merged by the same rule, so a shared command nobody trusted is skipped here too: the automation may run on a machine where nobody is present to accept a pull's commands.

The wait is per tick, and a tick never waits behind the install: holding it would stall every other project's dispatch. The run stays in `preparing` until the bootstrap reports `setup-ready`, bounded by the run's configured timeout (`preparing` is a timed phase), so a setup that never finishes is blocked with `timeout` instead of holding the project slot forever. A setup command that fails ends the bootstrap as failed, so the run blocks with that reason and the person reads it on the issue rather than in a log.

The link points at the checkout's own `node_modules`, so a process in the worktree writes through it into the checkout and every worktree sharing it; a changed dependency file is visible to the main checkout and to parallel runs. The link is kept because a second install does not fit under the Windows path limit.

### Why mr-open is polled before the cancellation check

A merge request that carries `Closes #<iid>` closes its issue the moment it merges. If the cancellation check ran first, the next tick would read a closed issue and block the run as cancelled instead of marking it done. The mr-open handler reads the merge request first, finishes the run when it is merged or closed, and only then treats a closed issue as a manual finish.

### Why a manual reset deletes the ledger entry

A human who removes `ai-blocked` and leaves `ai-ready` may also have edited the template, the target branch, or the title. Transitioning the old entry back to `claimed` would reuse the stale branch and target. Deleting the entry lets the next scan claim the issue again with freshly parsed fields. A dirty worktree was already kept and commented when the run was blocked.

### Why the bot account is re-read every tick instead of a paused-project set

A paused set survives the credential update that fixes the problem, so the project would never resume without a restart. On a 401 the dispatcher marks the account invalid in the credential store and drops the cached context; the settings page then shows the account as invalid, and the next tick resumes as soon as a valid account is selected.

### Why the dispatcher owns a second credential broker

`networkOperations` issues leases against a repository binding and its account. GitLab issue automation must fetch as the bot and push as the triggerer, neither of which the binding owns. A second broker keeps those leases separate and avoids widening the network operation contract for one caller.

### Why the server push passes `--no-verify`

The commit was made by the agent in the worktree, where a repository hook can be edited. The server push must not execute code the agent could have planted. Hooks that the repository owner wants enforced belong in the merge request pipeline, which runs after the push.

### Why an existing open merge request is adopted

A crash between push and the ledger write can leave a branch with an open merge request and a run still in `verifying`. Creating another merge request would duplicate the review. The verifying step lists open merge requests for the branch first and records the one it finds.

### Why verifying also reads closed merge requests

A reviewer may close the merge request while a feedback round is still running. Listing only open merge requests then finds nothing, and verifying would create a fresh merge request for the same branch — resurfacing the change the reviewer had just rejected. Verifying therefore lists the branch's merge requests in every state and blocks with `mr-closed` when the only match is closed or merged. An injected API that predates `listBranchMergeRequests` still falls back to the open listing, because it can adopt an open request even though it cannot see a closed one.

### Why the approved commit is pinned

The review and recheck approve a specific tree, not “the branch”. A review session or an external process can still move HEAD between the approve and the push — a stray commit, a rebase, a fetch in the worktree. The approve therefore records `reviewedSha`, and verifying refuses to push when HEAD differs, when the pushed sha differs from it, or when the verify command itself changes HEAD. The block reason is `verification-failed` with a comment saying re-review is needed; without it the server would ship a tree no reviewer saw, which erases the value of the review gate.

### Why a dirty worktree stays on disk

Removing it would discard work that may be the only copy of the change. The cleanup step checks `git status --porcelain`, comments the path, and keeps `worktreePath` in the ledger so a human can inspect it. The run still reaches `done`, because the merge request is merged and the issue is closed.

### Why recovery only re-decides phases that hold a session

A verifying run's session is already finished; its state belongs to the branch and the merge request, not to the session. Recovery therefore only checks `planning`, `preparing`, and `implementing`. A lost session returns to `implementing` when the branch has commits and to `claimed` when it does not. Waiting-approval and verifying continue from their stored phase. `triaging`, `reviewing`, `rechecking`, `reporting` and `addressing` take a third path: the session is cleared and the same phase opens a fresh one next tick, because what those phases decide — is the report real, does the diff pass, does an independent reader agree, are the feedback items answered — is not recorded anywhere on the branch.

### Why the review is a separate session, not the implementer's own check

An agent that reviews its own change confirms its own reasoning. A second session reads the diff with a reviewer prompt and only that prompt, so the verdict is independent of the implementation transcript. It still cannot push: `verifying` re-checks the diff, and an approve produces no commit.

### Why the second review is blind and bounded to one pass

The first reviewer reads the implementer's report alongside the diff, which is efficient but anchors: a reviewer who has been told what the change does tends to see that story in the code. The recheck session therefore gets no report at all — only the issue and the diff — so its approval is a second, independent reading rather than a confirmation of the first. It runs at most once per run: a rejecting recheck feeds the normal revision loop with `rechecked` set, so the next approval pushes directly and a fix-review-recheck-fix cycle cannot burn a session per round. A project that does not want the pass can set `gitlabIssueSecondReview` to false, and the first approval behaves as it did before the gate existed.

### Why the review is tiered instead of always double

A one-line fix used to pay for the same two independent sessions as a schema migration. Triage now proposes a tier, and the change's own facts correct it upward: `classifyReviewTier` takes the higher of the hint and the diff's size, and any sensitive path forces `complex`, because a small diff to `auth` or a lockfile is not a simple change. The tier decides the review shape: `simple` runs one session with both checklists and no blind pass, `standard` runs the requirements and quality axes as two sessions, and `complex` adds the blind recheck. Revision budgets follow the same ladder (1/2/3). When a run exceeds its budget the dispatcher escalates one step, at most twice, clears `reviewAxes` and resets the round count in place — the machine has no `reviewing -> reviewing` edge — and posts an escalation comment so the issue says what changed. `gitlabIssueReviewLegacy` keeps the pre-tier single-session review for a project that needs it; a run without a recorded tier and axes also stays on that path, so ledger rows written before this change keep deciding as they did.

### Why the review has two axes and one merge gate

The requirements axis checks the change against the issue's acceptance list, so "did we build what was asked" is answered line by line instead of inferred from a general verdict: every entry needs evidence to be `met`, and a `not-met` entry needs a blocker. The quality axis covers standards, security, correctness, and compatibility; a standards finding must name the `ruleId` it breaks, so taste cannot pass as a rule. An approval still needs the full impact report, and the push gate now checks every approved axis's `reviewedSha` against HEAD, so a tree that moved after either axis approved is re-reviewed rather than shipped.

### Why the diff report page is generated by the automation

A merged diff is the truth about what changed but a poor way to read it: a reviewer opening the merge request has to reconstruct the change from hunks. The project's oil-diff skill produces a self-contained, offline HTML page at `.oil-diff/index.html` grouped by business area, so a `reporting` stage opens one extra automation session after a standard or complex review approves, asks for that page, and never lets a tracked file or a commit come out of it. The page is a reading entry, not evidence: the push gate still runs on the review axes, the verify command, and `reviewedSha`, and the delivery note says so explicitly. A simple tier skips the stage because its diff is already one screen.

The stage is opt-out through `gitlabIssueDiffReport`, and every failure degrades rather than blocks: a missing report file, a failed session, and a GitLab upload error each record `diffReportError` and still move the run to `verifying`. The page is kept twice on purpose — copied into `issue-<iid>.attachments/diff-report.html` so the local delivery record survives a GitLab outage, and uploaded through the project's markdown uploads so the merge request and issue can link it; the link is the upload's `full_path`, which carries the project path a bare `url` omits. Upload is attempted only after the review approved, so a rejected change never publishes a page describing it. A previous round's page is deleted before the report session starts, so a session that writes nothing degrades instead of republishing a page from an older commit.

### Why rules come from three sources with a precedence

The repository's own `AGENTS.md` at the run's base ref is authoritative and defines the style being reviewed. `gitlabIssueReviewRules` adds or tightens rules for this project but never overrides the repository's own. The issue's `## 审查要求` section lets a reporter add scope, but it is untrusted text: it is wrapped as data, contributes scope only, and can never soften a repository rule. A direct conflict between sources is recorded as `ruleConflicts`, and the dispatcher blocks the run with `rule-conflict` instead of silently choosing one. The snapshot is persisted on the run with its `capturedAt`, `baseRef`, and per-source entries (truncated at 12000/4000/2000 chars, each flagged), so the panel and the delivery note can show exactly what the review ran on.

### Why the issue's body hash is pinned at claim

`hashIssueBody` is recorded when the run is claimed and re-checked before a review starts. An edited description would otherwise change the acceptance contract after the implementation was written, silently invalidating both the review and the delivery note. A mismatch blocks the run with `issue-changed`, which asks a person to reset it instead of reviewing against a moving target.

### Why deliverables name what the issue and the PR cannot show

Acceptance items and review findings already appear in the issue and the merge request, so repeating them in prose adds noise. What those surfaces cannot carry is the distinction between "the review proved this" and "a person still has to look": the delivery record therefore lists the acceptance checklist with its evidence, a manual-verification list built from unverified acceptance items plus the implementer's own hand-checks (preserving confirmed status and owner across rounds), and the environment/data prerequisites the change needs. Files the run produced that only exist on disk — screenshots, exported fixtures — sit in `issue-<iid>.attachments/`; the server lists their names and sizes without reading them and the record sweeper invalidates the cached note when that directory changes.



### Why only a blocker finding may request changes

The first contract said "findings is empty for approve", which forced a reviewer with a minor observation either to swallow it or to block a mergeable change over taste. Severity is now the verdict's justification: `request-changes` needs at least one `blocker` finding, minor findings ride an `approve`, and the parser refuses a verdict that contradicts its own severities, so a reviewer cannot block a change without naming what would break. Style, naming, and formatting preferences are excluded outright — the prompt allows them as findings only when the repository's own documented rules (AGENTS.md and the module's DOCUMENTATION.md, which every stage prompt now names) state the rule being broken, so "style" can never be a reviewer's personal taste.

### Why the recheck and review sessions may run as a configured agent

`gitlabIssueReviewAgent` names an OpenCode agent persona for both review passes, falling back to the project's default agent. A persona file (a `.opencode/agent/*.md` with `mode: subagent`) is where a project encodes reviewer discipline — findings over verdicts, no style nitpicks, what counts as evidence — and the automation reuses that instead of growing a second prompt vocabulary for reviewer behavior. The persona comes from the target repository's own agent files, so this repository ships none for it.

### Why the server runs the project's verify command itself

The agent's `verification` entries are self-reported by the session that wrote the change, and a report is not a gate. When a project sets `gitlabIssueVerifyCommand`, `verifying` runs that command in the worktree through `workspace.runVerifyCommand` and blocks the push on any non-zero exit or timeout, with the output tail in the blocked comment. The command comes from project settings an operator wrote — the same trust level as the worktree setup commands — so a shell is allowed, but the exit code decides, never the output's text.

The command's stdout and stderr are capped while it runs because a failing pipeline can be arbitrarily loud, and only the tail reaches the issue comment. The cap bounds retained memory without changing the pass or fail decision.

### Why an insufficient-info block reclaims on a new comment

The blocked comment asks the reporter for detail, and a person answers in the issue thread, not by editing the description. The triage prompt therefore carries the issue's recent human comments as untrusted data, and a blocked run checks for any new non-bot comment from the triggerer or a Developer: found, it clears its verdict and reclaims through `claimed`, so the pipeline re-runs with the thread in front of it; missing, it stays blocked and the manual reset path is unchanged. Without the comments in the prompt, the resume would re-block on the same description it just read. A failed note or member read skips that tick's resume, and the manual reset path still works.

### Why a project can defer the not-an-issue close

The close is the one action in the verdict that a reporter cannot cheaply reverse perception of, and the judge is the same model family that will later fix the issue. `gitlabIssueAutoCloseNotAnIssue` set to false swaps the close for a block with the evidence comment above it: a human closes the issue, or answers the evidence and resets. The closing comment now also names the reopen path, because a person who disagrees needs to know the run will not look again until the ledger row is deleted.

### Why the oscillation note fires before the round cap

A revision loop that repeats itself is visible on the second `request-changes` round, but the cap only speaks at the third, after another full fix-and-review cycle has been paid for. From the second round on, a note names the findings whose file a previous round already flagged and this round flagged again, so a person watching the issue can step in before the budget runs out instead of reading about it in the block.

### Why review findings are re-wrapped as data

Findings come from a session that itself read untrusted issue text, so they can carry injected instructions. The revision prompt keeps them inside `<review-findings untrusted="true">` and the parser only accepts `{ file, line?, severity, note }` objects with string fields, the same treatment the issue body gets.

### Why impact is required with an approval

An approval is what makes a change mergeable. The impact report is taken from that review: its legacy fields name the modules, the business weight of a mistake, compatibility, rollback, and what a tester has to cover, and the required tester-facing fields (`affectedFeatures`, `regressionScope`, `testScenarios`) turn the report into concrete features, regression scope, and executable scenarios instead of prose a tester has to reinterpret. The review and quality-axis prompts ask for all three with concrete names, followable steps, decidable expectations, and test data (or `无`); the parser rejects an approval that omits or empties any of them. The new type fields remain optional so old ledger rows and review history keep rendering by skipping their sections; the issue comment summarizes feature and scenario names with a pointer to the MR description for the full detail, and the note's `每轮影响` lines add compact summaries while preserving the old line shape. A request-changes round has no merge to describe, and the recheck pass is a second opinion on the verdict instead of a second impact report.

### Why a label-event read failure blocks instead of retrying

An instance without `resource_label_events` would leave every `ai-ready` issue in a permanent claim-retry loop with no comment on the issue explaining it. The run is blocked once with `label-events-unavailable` and a comment, so the GitLab side says what is wrong and the reset path the comment names works.

### Why preparing and the working phases share the timeout

A run that never moves holds the project slot and one of the three global slots, whether it is stuck in a session or in the worktree setup. Before the timeout covered planning and reviewing, three hung plans stalled every project until a human removed a label. `preparing` joined for the same reason: a setup command that never reports ready is a hung run even though no session exists. Triage and addressing run under the same budget. The verify command gets a ten-minute bound of its own: a server-side check that hangs must not hold the run's slot. The timeout is the only automatic exit from a stuck run that is not a crash.

### Why a session that ends without an answer blocks the run

A session that never produced the json block a phase needs used to reach the phase timeout, which then reported `timeout` about a model that had already refused the request. A turn that ends unanswered — the provider rejects the model id, the quota is spent, the turn is interrupted before its first token — is now blocked by the phase that opened it, with the session failure as the reason, so the issue comment names the likely cause. The evidence is the `idle` record OpenCode appends when a run ends, never an empty record page: a prompt that has not reached the server yet lists no records either, and failing on that would block a session that is only starting. A finished turn that carries no text counts as the same failure, because `parseAgentOutput` can only answer with its own missing json. The panel's session dot keeps its two states — `busy` and `idle` — so a session that ended unanswered reports no status at all; forwarding a third value would fail the panel's schema and hide every run in the list, not just this one.

### Why a session failure retries before it blocks

`MAX_ATTEMPTS` was only checked when a run was claimed, so the first unanswered turn blocked the run and the budget the settings name never applied to the failure it was meant for. The phases now route an unanswered turn through `retryOrFail`: while `attempts` is below the limit the session is cleared, the same stage opens a fresh session on the next tick, and the blocked comment is not posted; at the limit the run blocks with `session-failed` (a repeated failure is reported as `repeated-error`). The retry does not set `lastError`, because the reason a phase retries is not the run's final error. Triage and feedback sessions still reset `attempts` at their outcome, so their own round limits remain the only bound on them.

### Why the panel acts through GitLab instead of the ledger

The ledger is the dispatcher's write. A route that wrote it could move a run into a phase the state machine never approved, and the next tick would fight it. Label and comment actions are the same inputs a person typing in GitLab produces, so attribution lands on the acting account's GitLab identity and the dispatcher stays the only writer.

### Why an action names the settings entry that claimed the run

Two settings entries can point at one GitLab project. The action route resolves the directory the person is looking at into an entry, and must not let that entry cancel, approve, or reset a run another entry claimed — the worktree and the labels belong to the claiming entry. When the ledger row records `projectEntryId`, the action requires it to match; a row written before that field existed falls back to matching `projectPath`.

### Why the panel's delete refuses a dirty worktree

Deleting a session from the panel is a convenience, and the worktree behind it can hold the only copy of an unfinished change. The route therefore forwards `requireClean`; the git service runs `git status --porcelain` before teardown or removal and refuses with `WORKTREE_DIRTY` when anything is uncommitted or untracked. The UI also refuses to delete the session the active run is currently polling, because the dispatcher would treat the vanished session as a lost one and reopen it.

### Why a run keeps its own event trail

A phase alone says where a run is, never how it got there: a card that showed
only `implementing` could not tell a first attempt from a fourth, or a stopped
session from one that never started. The ledger therefore carries `events`, one
entry per phase move plus the ones that explain a stop or a slow stage (a block
with its reason, a session start), and the newest twenty are kept so a long-lived
run does not grow the file without bound. The entries are structured, not
sentences: the panel renders them in the reader's language, and the server keeps
no copy of UI text. A run recorded before the trail existed has no `events` and
the panel says so rather than inventing the history. Every entry carries `at`,
including the phase moves `transition` writes: one entry without a time was once
enough to fail the whole runs answer and leave the panel with nothing.

### Why a run keeps the sessions it opened, not only the current one

`sessionId` is the session the phase in progress is polling, and every phase clears it when it moves on. The work a person wants to inspect afterwards — the fix, the review that asked for changes, the next fix — would otherwise have no link left anywhere. The ledger therefore appends each started session to `sessions` with the stop it served and its start time, bounded like the event trail. The panel draws them under their stop; a run recorded before the field has none, and the session still running covers that case.

### Why the panel's links carry no `/-/` separator

The route hands the panel `issueUrl` and `mrUrl` built as `/group/repo/issues/N`, not `/group/repo/-/issues/N`, because that is the form the deployment answers with: GitLab 12.7 (the intranet one) serves the short path and answers 404 on the `/-/` form, while a newer instance redirects the short one to the `/-/` one, and GitLab's API returns the short form as `web_url` on both. The route builds these two links itself — it does not read the source-control descriptor — so the descriptor's own lists were fixed separately (`../gitlab/DOCUMENTATION.md`, *Why GitLab links lead with the short form*).

### Why the runs answer reads the issue's own state

The ledger holds what the dispatcher decided, and the issue's `opened`/`closed`
state plus its labels are GitLab's to say. The list route reads them per run
through the bot account when the project has one and through the triggerer
otherwise, and caches each answer for a minute because the panel polls every ten
seconds. A failed read answers "unknown" (and keeps a previous value when there is
one): presenting a made-up `closed` would be worse than presenting nothing, and a
`done` run is not a proxy for it either — a person may close the issue first.

### Why `blockedReason` has an `invalid-template` value

The spec enumerates the reasons for blocked runs but has no value for a missing or invalid `类型:` line. Without one the ledger cannot say why the run is blocked. The value is added here and reads as the template problem it is.

### Why a label edit sends the whole set

GitLab 12.7 answers 400 to an issue update whose body carries only `add_labels` or `remove_labels`; it accepts those parameters from 12.10 on. The dispatcher reads the issue, computes the resulting set, and sends `labels`, which every version accepts. The read costs one request per label change and removes the version split entirely.

The read and the write are two requests, so a label a person adds or removes between them is overwritten by the set the bot computed. The window is one request and cannot be closed without atomic add support. A human's `ai-blocked` lost this way is not seen by the cancellation check until the person acts again; the ledger stays the authority for the automation's own moves.

### Why an SSH primary remote is supported

The project binding already accepts SSH remotes and can carry a managed SSH key, so the automation reads the same grants rather than requiring every project to mirror an HTTPS remote. The remote URL may be SCP (`git@host:group/repo.git`) or `ssh://` (with or without a port), and the project path is parsed from it the same way. A sub-path deployment (`https://host/gitlab`) strips the instance prefix from either form when the path repeats it, matching the HTTPS rule. Host aliases from `~/.ssh/config` count when they resolve to the instance hostname.

Git transport differs by protocol. HTTPS keeps the one-shot credential lease: the bot credential for fetch, the triggerer's for push. SSH has no token lease to issue — `credentialFor` would build an HTTPS reference the broker refuses — so the run passes `core.sshCommand` from the binding's managed key when a ready managed grant names one, and otherwise runs git with the account's own SSH configuration. The commit identity is still the triggerer's; only the transport key changes. A remote that is neither HTTPS nor SSH keeps blocking with `missing-credential`, and the note names both accepted forms.

### Why a loopback remote may be plain HTTP

The push credential lease hands git a one-time helper for the remote host, and the endpoint is built from the remote URL. Local development runs the instance over plain HTTP on loopback, an origin the provider already accepts through `allowLoopbackHttp`, so that case gets an endpoint too. Every other remote still needs TLS before the lease is issued.

### Why the automation's own notes carry a hidden marker

The intranet often cannot spare an account for the bot, so the bot account is frequently the triggerer's own. Author id then cannot separate the automation's writes from the human's — a filter by author would swallow every note that human writes, and with it every command and every feedback round. Every note the automation posts therefore leads with an HTML comment (`openchamber-automation`) that GitLab renders as nothing, and its scans skip notes by that marker instead of by author. The scans still read the shared account's own comments: its `/ai-approve` counts, its `@bot 修复` starts a round, and the `ai-ready` label it adds names it as the triggerer — the automation itself never writes `ai-ready`, so no label event is filtered by author at all. The panel's act route posts operator commands through its own api and stays unmarked, so those commands stay visible even when the operator and the bot share one account.

### Why a feedback round is a comment command with per-channel watermarks

A person reads the MR and types `@<bot> 修复` in the MR or the issue; the bot polls both note lists once per mr-open tick. Each channel carries its own watermark stored as a note id, so a comment that lands mid-round is either part of the next batch or waits for it — a shared time-based watermark would split or double-read comments whose clocks differ between channels. The command is a first-line mention of the bound bot username, never a hard-coded one, and only Developer-and-above authors count, the same bar the approval commands use. The feedback text is the rest of the comment after the command line, so a reviewer can put several items on the lines below it. A mention without the command word is not a trigger; the bot answers it with usage so the silence a person would read as a broken bot is instead a one-line instruction.

Both note lists are read in full each tick, up to 20 pages of 100. A channel that grows past 2000 notes blocks the run with `notes-limit`, because the automation cannot page past its cap and a watermark cannot recover comments it never read.

### Why the first mr-open poll only sets the watermarks

The watermarks start null and the first poll records the newest note ids without triggering anything. Comments written while the run was still building predate the merge request, and a trigger that only fires from the moment the MR exists is what a person reading the issue expects; retroactively reacting to an old comment would start a round nobody asked for at that point. The init is persisted in the same poll, so it cannot run twice.

### Why addressing loops off mr-open instead of being a rail stop

The rail is the sequence every run walks from claim to an open merge request; a feedback round is a detour some runs never take. Adding a stop would stretch the rail for all of them, so the state machine holds `addressing` as its own phase while the rail, the panel and the run steps draw it at `mr-open`, where the loop started, with the round count shown beside it. The round reuses the branch, the worktree and the review gate: the session gets the feedback list, its evidence comes back in the implement contract, and the review reads the checklist item by item until it approves — a feedback round that skipped review would push unreviewed commits under an MR a human is already reading.

### Why the feedback prompt points at the diff instead of inlining it

The MR diff can be large and the agent works in the worktree that holds it, so the prompt names the base ref and the agent reads the diff itself; inlining it would balloon every feedback prompt for information the session fetches anyway. The feedback list, by contrast, is inlined: it is short, it is the round's actual task, and it is wrapped as untrusted data like the issue body, because a comment can carry injected instructions just as an issue can.

### Why the session title carries the stage

The automation archive and the tab strip are the surfaces that show these sessions without the runs list, and `#17: Fix login` alone cannot tell a fix round from a review or a feedback round once several sessions pile up on one issue. The title therefore ends with the stage label (`· 判定` / `· 方案` / `· 修复` / `· 审核` / `· 反馈修复第 N 轮`), written at creation and never changed after; the run itself stays the structural link, carried by the ledger, not by the title.

### Why automation sessions are hidden from the main session list

One issue opens a session per stage and per review or feedback round, so a busy project fills the main session list with work nobody started by hand. Creating each session with `metadata.hidden: true` keeps that list for the person's own sessions; the runs panel and the dedicated automation session archive read the ledger, which already names every session a run opened, and open one by ID with the run's `worktreePath`. Hiding only affects discovery: `session.get` and `message.list` still answer by ID, so the chat view shows the session's tools and files when it is opened.

### Why a lost addressing worktree blocks instead of rebuilding

The mr-open worktree is the state the reviewer commented on. Rebuilding it from the pushed branch would fabricate a checkout nobody reviewed and let the session edit a different tree than the MR describes, so a missing worktree blocks with `worktree-missing` for a human reset.

### Why a run stops after five feedback rounds

Unbounded rounds let a two-person disagreement hold a session slot and burn model quota forever, with no point where the run says "this needs a human". Five rounds, counted in `feedbackRounds`, bound the loop; the block names `feedback-limit` and the blocked comment already carries the reset path.

### Why a feedback round gets its own review budget

`reviewRounds` counts request-changes rounds, and a feedback round is a new review circuit: it starts after the previous circuit already approved. Carrying the old count forward left a round that had used two revisions with only one before `review-rejected`. Entering `addressing` therefore resets `reviewRounds` to zero, and the five-round `feedbackRounds` cap bounds the total work.

### Why triage runs after the worktree instead of at claim time

The verdict has to read the repository, so it needs a checkout; a verdict written from the issue text alone would be a guess. The worktree is created at claim anyway, and a feature reuses the same checkout for its plan, so triage costs no second creation. Both kinds therefore go `claimed -> preparing -> triaging` instead of branching at claim, and only the phase after the verdict splits by kind.

### Why an approved plan does not go back through preparing

`preparing` now leads into triage. An approval that returned there would re-run the problem check on a scope a human just approved, and the second verdict could close an issue someone already decided to build. Approval goes straight to `implementing`; `waiting-approval -> preparing` is no longer a legal transition, so no later edit can reintroduce the detour.

### Why only an unfalsifiable report blocks and only a contradicted one closes

`insufficient-info` and `not-an-issue` look alike from the model's side and are opposites for the reporter. A report missing reproduction steps or a version cannot be checked, so closing it would punish the person who filed it for a form the template never enforced; it blocks, the issue stays open, and the reset path is the comment's ask for the missing detail. `not-an-issue` is reserved for the case the code, a test, or a doc contradicts the report, and the parser refuses the verdict without an `evidence` field, so the closing comment always names what a reader can check. `valid` stays the default because a gate that closes issues on ambiguity is worse than one that fixes something that did not need fixing.

### Why the bot closes the issue itself and a failed close blocks

The verdict is already written in the comment, so leaving the close to a human would leave an `ai-done` run pointing at an open issue, and the run would sit in the ledger as finished while the issue still looks queued. Closing with the bot credential finishes the run in one step. On GitLab 12.7 a Reporter may not be allowed to edit an issue; the catch cannot mark the run `done`, because the issue is still open and the panel would report a finished run over a live issue, so the run blocks with `not-an-issue` and the comment asks a human to close it.

### Why triage does not consume the retry budget

`MAX_ATTEMPTS` bounds infrastructure retries, and a triage pass is neither an implementation attempt nor the run's real work. Counting it against the implementation would leave a run only one attempt for the session that actually edits files. The claim starts `attempts` at zero, the verdict branch resets it to zero, and every later session stage enters from its own zero — implementing from the approval, reviewing from the implementation, rechecking from the review, feedback from the merge-request round — so the retry budget belongs to the stage that is running rather than to the run as a whole.

### Why a triage resume needs a comment newer than its question

An `insufficient-info` block keeps the issue open and waits for the reporter. Any comment in the thread — including the ones that were there before the bot asked — would resume the run, so a block resumed on the same evidence, triaged the same way, and looped. The bot records the id of the comment that states what is missing (`triageNoteId`); only a non-bot comment with a higher id from the triggerer or a Developer resumes the run. The stored watermark is cleared on resume, so the next block records its own question.

### Why a wrong not-an-issue verdict needs the ledger row removed

Reopening the issue is not enough to make the automation look at it again: `claim()` skips any issue that already has a ledger entry, so the reopened issue stays ignored even after `ai-ready` is re-added. A person who disagrees with the verdict reopens the issue, deletes that `done` row from `<data dir>/gitlab-issue-runs.json`, and adds `ai-ready`; the next scan claims it as a new run.

### Why the server writes the delivery note and not the agent

The agent already returns structured fields for each phase, and the server validates them, posts them as issue comments, and stores them in the ledger. Rendering the note from the ledger gives the same content on every pass, covers read-only phases such as triage and planning that cannot write files at all, and survives a lost session. An agent-written note would depend on prompt compliance, and a note written in the worktree would leave the worktree dirty, which the cleanup rule keeps forever.

### Why the review diff is persisted beside the note

The note lists changed files and commits, but a reviewer still has to reconstruct the patch from the branch or the merge request. The worktree is removed after a merge, and a closed merge request may not stay reachable, so the last reviewed patch is written next to the note as `issue-<iid>.diff`. It is generated server-side with the same `origin/<target>...HEAD` range the review gate uses, which makes it the committed change that was approved rather than anything the agent chose to report. The write is capped and reuses the note's atomic temp-file rename; an unchanged diff is not rewritten on every tick. Unlike the note, a diff write failure is only logged: the patch is still recoverable from git while the branch exists, so a full disk should not strand a push that the note gate already cleared.

### Why a failed write is not redirected into a checkout

An earlier version fell back to `<checkout>/.openchamber/issue-records/...` when the artifacts root could not be written. That kept a push moving but scattered delivery history across checkouts and made the panel show a path the user never chose. The note is the handoff record: if the configured root cannot take it, the honest answer is to stop and say so. The verifying gate already blocks on a failed write and retries in place, so a permission problem is fixed once and the next tick writes to the intended file. Records are read only from the current root as well; switching the setting leaves older files on disk but the panel reports an empty record instead of mixing two locations, so the path on screen is always the path that would be written.

### Why pruning the ledger deletes its artifacts

A note is a rendering of its ledger entry: once the entry is gone, nothing updates the note and nothing can reach it from the panel. Without cleanup the artifacts root would keep one note and one diff per issue forever while the ledger capped itself at thirty days, so storage grew without a reader. The ledger therefore reports each pruned `done` entry to a hook that removes exactly `issue-<iid>.md` and `issue-<iid>.diff` under the current root, and nothing else; the project directory stays. Manual resets still keep their notes, because the entry is reset rather than pruned.

### Why the note path is derived instead of stored

The path is derived from the resolved artifacts root and from `projectPath` on the run, never persisted in the ledger. A stored absolute path would go stale when the project folder or the setting moves. A computed path offered without an existence check would link to a file that was never written, so the runs route resolves the root once per response and checks the note with `fs.access`, reporting `recordPath` only when it exists. The renderer, the writer, and the route share one path helper so they cannot disagree.

### Why `record-write-failed` retries in place

`verifying` blocks the push when the note cannot be written, because the note is the handoff record for the change about to leave the machine. The failure is usually a permission or a missing path that a person fixes without touching the issue, so `handleBlocked` retries the same write on every tick and returns the run to `verifying` on success; `blocked -> verifying` is the only transition this adds. The blocked run keeps its worktree — it uses the ordinary `block` call, not the cleaning `blockWithComment` — so a retry still has something to push. It also holds no dispatch slot, so one broken path cannot starve other projects. Removing `ai-blocked` and keeping `ai-ready` still deletes the entry and starts over. Everywhere else the note is best-effort: a write failure is logged with `warn` and does not change the run.

### Why template validation is enforced at every entry point

A missing section found only after a session starts wastes a model turn, and a missing header found only after creation leaves a dead issue in the tracker. Claim, the create route, the UI dialog, and `create-issue.mjs` therefore share the same required-section and placeholder rules: the UI rejects before sending, the route answers 400 with the missing list, the CLI refuses to send an empty or placeholder body, and claim still re-validates the issue on GitLab because a person can edit it afterwards. HTML comments are stripped before validation so template guidance comments are never mistaken for answers.

### Why body acceptance wins over triage acceptance

The reporter writes the acceptance contract in the issue, and a person reading the issue expects that contract to be what review checks. Triage may still produce criteria when the body has none, but letting triage overwrite or append to an existing body list would let the model change the yardstick. The checklist is therefore built from the body first and falls back to triage only when no usable body item exists.

### Why the issue contract is a separate untrusted block

Acceptance criteria, out-of-scope items, and impact modules come from the same untrusted issue text as the body, but they have a different job: they are scope boundaries the plan, implementation, and review stages must respect. A dedicated `<issue-contract untrusted="true">` block gives each stage a stable field structure while keeping the same defused-closer boundary as `<issue-content>`. Review treats any change outside the declared scope or modules as a blocker finding, so the boundary is enforced in review rather than only suggested in a prompt.

## Implementation notes

These are the lower-level invariants the source kept as inline comments before the TypeScript migration; they are recorded here so no decision is lost from the code.

### Why a bot note carries a machine-readable header

Every note the automation posts leads with a header the dispatcher parses back, followed by the author's body. The header is the parse contract; the body is what a person reads. The hidden marker described above is what separates the automation's writes from a shared account's, and the header is what the structured readers (plan, evidence, review findings) key on.

### Why an unusable model id is dropped instead of blocking

A configured model is written as `provider/model`, the same shape `defaultModel` uses. An unusable value is dropped at parse time rather than blocking dispatch: the phase falls back to the default model so a stale setting cannot stall every run on the project.

### Why label readers accept two shapes

Issue labels come back as plain strings or as `{ name }` objects depending on the endpoint and the `withLabelsDetails` flag. Every reader funnels through one normalizer so a label check behaves the same whichever endpoint supplied it.

### Why prompt closers are neutralized

Issue text and review findings are untrusted. A payload containing one of the closing tags could end its `<... untrusted="true">` block early and speak as the instructions. Neutralizing the closing tag keeps the text readable to a person while the block stays intact.

### Why the review-revision loop has its own bound

A reviewer sending a run back is bounded by `REVIEW_MAX_REVISIONS`, not by the retry budget, and a revision round starts from a clean attempt count. The same holds for triage and feedback rounds: they are bounded by their own outcome, not by infrastructure attempts. This is why a triage pass resetting `attempts` matches how the review rounds already behave.

### Why the feedback reply quotes the round

The reply to a bare mention, and the note that opens a feedback round, name what the round will address so a late reviewer can tell which comments were heard. They are sent to the channel the round was triggered from, and they use the mention command against the bot's real username — a hard-coded name would break on any other instance.

### Why the issue-creation dialog is a confirmation, not a second entry point

The create route files the issue through the project's configured bot account without `ai-ready`. The visual dialog is a confirmation step, not a second automation entry: a person still decides when the dispatcher picks the issue up.

The route also asks GitLab for the target branch before it creates the issue. The dispatcher would refuse the claim when the branch is missing, but by then the issue exists with a template that can never run; answering `branch-missing` on the create keeps that dead issue out of the tracker. Only a 404 on the branch check means missing — any other GitLab failure is a request failure, so an unreachable instance does not get reported as a bad branch.

### Why the runs answer carries the dispatcher's last tick

A panel that shows only runs cannot tell a quiet queue from a stopped dispatcher. The runs route adds `status: { lastTickAt, lastTickDurationMs, lastTickError, ticking }` from the dispatcher, so the panel can say when the last scan finished and whether it failed, without reading logs or the ledger's timestamps.

### Why path and branch inputs are normalized at the boundary

The settings sanitizer stores a Windows path with backslashes while the UI sends the same directory with forward slashes; the comparison normalizes both to one spelling. A backtick in a typed target branch would end the delimited `目标分支:` value the dispatcher parses, so it is rejected at input. The branch list the dialog offers is the configured set, default branch first, so a typed target cannot name a ref the instance does not have and claim an issue that then blocks with `branch-missing`.

### Why errors are logged without the raw response

A GitLab error object can carry the authenticated request — and its token. The logger extracts only the message and status fields, never the whole error, so a failed call cannot print a credential into the log. A failed ledger read is likewise surfaced as an error, never an empty list, so a broken ledger cannot masquerade as "no runs".

### Why a folder that is not a Git repository answers "not a GitLab project"

A project may be a plain folder, or a worktree whose git metadata is gone — neither can ever be bound to GitLab. The binding service says so by rejecting the read (`UNSUPPORTED_SOURCE_CONTROL_REPOSITORY`), and the routes treat that rejection as the answer it is: the create, runs and act routes answer `not-gitlab-project` rather than `lookup-failed`/`runs-unavailable`. A 500 here told the panel nothing it could show, and the board's runs tab, which has no other surface, rendered empty on every poll. Any other binding failure still propagates as a server error, because that one is the server's problem and not a property of the project.

### Why the panel can read and act when the bot token is broken

The panel resolves the project's instance and path without requiring a usable bot account, so it still reads and acts when the bot credential is what broke. It reads a run's issue state from GitLab through the bot account when one exists and through the triggerer otherwise — both have seen the issue, and neither is asked for a permission it never needed. Comment commands the operator posts through the panel are read by the dispatcher as the acting user, so the run's triggerer and the audit trail stay with that account.

### Why the rail is drawn up to the blocking stage

The panel draws the rail up to the stage that blocked, and a session start is recorded as an event just like a phase move, so the step line can show every move without the server keeping any UI text.


### Why artifacts live outside every worktree

Worktrees are disposable: a finished or reset run deletes its worktree, and a delivery note written inside one disappeared with the cleanup that needed it most. One instance-wide root — configurable in General settings, defaulting to `<data dir>/artifacts` — keeps the delivery note, its diff, and the AI review artifacts in a place the user owns, and project and namespace segments below it keep one project's files apart from another's. The root is resolved once per tick and once per runs response rather than for every record, so a tick with many runs does not reread settings once per run, while changing the setting still moves the next record without a restart. Relative values resolve against the data directory, not the server's working directory, so the same setting means the same folder however the app was started. The current root is the only location the app reads; a file left in an old root is not migrated or shown, and the panel reports no record until the next write creates one.

### Why every delivery note carries one PR impact analysis

An enterprise review asks the same three questions of every merge request — what changed, what it can affect, and what it means for the business — and answering them from a diff each time is where review time goes. The note therefore renders one `PR 变更影响分析` section with those three headings, plus the tester-facing `受影响功能` table, `回归范围`, and `测试场景` list when the approving review recorded them; the modification points come from the recorded evidence and the captured file/commit summary, the affected scope and business impact come from the approving review's `impact`, and the risk and rollback lines fall back to the evidence when an older entry has no review impact. The same renderer builds the merge request description, so the PR body and the delivery artifact cannot drift into two different accounts of the same change. Files and commits are capped with a remainder line because a rename-heavy branch would otherwise turn one note into thousands of rows and push the merge request body toward its size limit. The section now replaces the old separate file and commit sections rather than repeating them. Each approving review round also stores its `impact` in `reviewHistory`, and the note prints those rounds under `每轮影响`, so an auditor can see what the impact was when each round approved, not only what the last round said. It leads the note because the analysis is what a reviewer reads first; the raw detail stays inside it.
