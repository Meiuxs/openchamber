# GitLab automation runs

What the server's run ledger means for the UI, in one place: the runs page shows
every run of a project (or of all projects), and the board's preview shows the
one run that belongs to the item it has open.

## Contract

- `runModel.ts` owns the ledger answer (`runsResponseSchema`), `Run`, the phase
  list, `phaseLabelKey`/`guideKey`, the rail a kind walks, the run's own history
  (`runEventSchema`), the sessions it opened (`runSessionSchema`) and the issue's
  state (`issueStateSchema`), and `formatAge`. Everything that reads a run goes
  through it, so a new ledger field is added once. `projectEntryId`, `sessions`,
  `events` and `issueState` are optional: a server older than those fields still
  lists, and only the global view's actions need the first one.
  `recordPath` and `projectDirectory` are optional too and transform to null:
  a run whose delivery note was never written, or whose settings entry is gone,
  simply offers no note action.
- `GUIDE_KEYS` includes `record-write-failed`: a run blocked on the delivery
  note explains that the note could not be written and names the folder or path
  to fix, and says the automation retries on its own.
- `useGitlabRuns(directory, { pollWhileActive, includeDone })` reads
  `/api/gitlab-issues/runs`; a `null` directory asks for every project. A failed
  read keeps the last list and sets `error`; a first read that failed is drawn as
  an error, never as the "no runs yet" guide. A directory the server says is not
  bound to GitLab sets `notBound` instead, because that is an answer, not a
  failure — a folder that is not a Git repository is answered that way too, so
  the board's tab says "not a GitLab project" rather than nothing. `error` is
  shown with a retry on the page and in the board's tab alike: with no list
  behind it, a tab that rendered nothing read as a load that never finished.
  `includeDone` adds the ledger's finished runs to the global answer
  for the history tab. `dispatch` carries the response's dispatcher status:
  the workbench shows the last tick time in its header and a failed tick as a
  warning above the list, so a quiet queue and a stopped dispatcher look
  different. The project response also carries `automation`: whether the
  settings entry is dispatching, and why not (`off`, `missing-bot`,
  `invalid-prefix`, `invalid-timeout`). Each run carries the same answer as
  `automationEnabled`, because the all-projects list now includes runs from a
  project whose switch was turned off after the run started.
- `requestRunAction` is the only write. It posts the action as the bound account
  the caller names; that account may be the project's bot account, because the
  dispatcher tags its own notes with a hidden `<!-- openchamber-automation -->`
  marker instead of relying on author identity. The server decides what the
  action means in GitLab.
- `useRunAccounts` decides which bound accounts may act on a run, matched by
  host: the ledger stores a base URL, an identity may spell the same host
  without the scheme.

## Polling

The page polls every ten seconds while it is open, and stops after five
consecutive failed reads or when the directory is not bound to GitLab; a manual
refresh starts the cycle again. The board's per-item row asks
for `pollWhileActive`, which polls only while a run is still moving
(`polling.ts`, `shouldPollRuns`); an empty or finished answer waits for a manual
refresh or for the tab to become visible again. Both read once when the tab
returns.

## The runs page

The page is a split view. The left column is the scanning list, with two tabs:
"Open" holds what waits on the person, what is blocked and what is running, in
work-state order; "History" holds the finished runs. The tab says the state, not
a promise about it: a run that retries on its own is still open. A row is two
lines and holds nothing to press: the issue
title with its number, kind and (in the global view) project on the first, then
the state once, the stop it is at, its plain duration and the branch on the
second. A run that retries on its own says so in place of the state word,
because "blocked" would invite an action the automation will take anyway.
Everything a person decides — the next step, the buttons, the links, the
sessions — lives in the detail pane, so the list stays uniform enough to read
down in one pass. Selecting a row marks it with a bar in its own state colour.
The project is named the way the sidebar names it — its label, else its folder
name, never the directory path (`projectLabelOf`); its tooltip adds the origin,
because two connections can name a project alike.

The search box filters on what the row can be recognised by: the title, `#iid`,
`!mrIid`, the branch, the project label, and — once the query has two characters
— the titles of the sessions the listed runs opened. A row that is only here
because of a session says `Session: <title>` on its second line, so a run whose
own words look unrelated does not seem to have matched at random. When the query
matches only the other tab, the list says so and offers the switch
(`crossTabOf`) rather than claiming nothing was found; the History tab answers
the same way in reverse. The two tabs are never both searched blindly: the hint
is a button, so the person sees the result set before leaving the tab they were
reading.

`RunDetail` is that pane. Its head answers "where is this" before "what do I
press". The title line is the back button (stacked layout only), the run's name,
one state pill and the run's age as a plain duration. The pill speaks the same
four words at every phase — waiting, blocked, in progress, done — instead of the
twelve phase names the ledger uses, and a run that retries on its own gets a
neutral pill with the retry word, so the pane never reads as a call to act. The
identity row under it holds the issue link (or its bare `#iid` when the ledger
has no URL), the kind, the project, the merge request, and the branch
right-aligned with its icon, clipped visually while `title` keeps the whole
name. Below come the Now block with its buttons, the flow log, and the report
sections: requirements and design, execution plan, changed files, review,
impact, verification. `useRunFiles` prefers the ledger's `changeSummary`
(complete, already on the wire) and only falls back to the sessions' message
histories when an older run has none. The fallback keys off the run key and its
session list, so a poll that replaces the run object does not re-read or blank
the file list. One unreadable session leaves the other sessions' files in place.

The pane is keyed by `run.key`, so its scroll position, report fold and
technical-detail disclosure belong to one run and cannot leak into the next.
The all-projects view remembers the detail scroll per run for the trip through a
phone's chat and back. A blocked run shows the mapped next step first and keeps
the server's original `lastError` behind "Technical detail"; a known cause such
as a branch checked out elsewhere gets its own sentence instead of the generic
verification guide. A run from a project whose automation is off says so above
the Now block and offers project settings.

History owns its conclusion filter, but the empty state distinguishes "no
finished runs" from "no runs match this filter" and offers the way back to all
conclusions. A search that matches only the other tab still points at that tab,
including when the history filter is what hid the match.

`RunTimeline` is the flow log: one vertical line, one row per `railOf(run)`
stop, each with its state (done, current, blocked, pending), the time it was
entered (`timelineOf` reads the first recorded event, else the stop's first
session) and the sessions it opened, nested underneath. A blocked run marks the
stop it was blocked from instead of adding one, because `blocked` is a state of
the run and not a place in its sequence; a run whose ledger does not say where
it blocked highlights no stop rather than guessing the first. Opening a session
shows it read-only in the side panel, beside the run that opened it: the ledger
only records session summaries, so the chat view is the log detail and the
timeline is its index. `openRunSession` owns that choice. On a desktop it admits
the session's directory first (an automation session lives in a worktree the
client has not otherwise seen) and then opens a pinned chat tab with
`readOnly: true`; the tab's own menu still offers "open in the main chat" for a
person who wants to reply. A phone, VS Code and a run that names no directory
keep the old navigation — close the page and take the chat in the main view —
and so does a failed admission, because a run page is a safer place to stand
than a panel that cannot read its session. `SessionTrail` stays the in-card
version for the board's per-item status.


Which stops show is `railOf(run)`; a blocked run marks the stop it was blocked
from instead of adding one, because `blocked` is a state of the run and not a
place in its sequence. A run whose ledger has no events (one recorded before the
trail existed) says so, and shows nothing invented. The same derived finish the
pane shows for a hand-closed not-an-issue run is passed into the flow log, so a
finished run never draws a red blocked stop. A stop entered on an earlier day
shows its date as well as its clock; the current stop carries
`aria-current="step"`, and the done/current/pending states have screen-reader
words in addition to their marker.

`addressing` — a comment-driven fix round on an open merge request — is a loop
off `mr-open`, not a stop of its own, so the rail keeps its fixed stops and
`railStopOf` draws an addressing run and its sessions at `mr-open`, where the
loop started; how many rounds it has been through rides on the run as
`feedbackRounds` and shows beside the review round. Both fields are
optional-read, so a server older than them still lists.

`sessionTrailOf` is the one source the compact trail and the file collector
read: `SessionTrail` draws the one-line list on a folded card, and
`useRunFiles` uses it to decide which sessions' messages to inspect. The folded
card keeps the trail visible because the sessions a fix and its reviews opened
are the run's work — a card that shows only the live session hides everything
that already happened, and each session's chat view is a click away.

A stop's clock comes from the first event that entered it *and* carries a time:
a stop is entered by the move and, when it starts a session, by the session start
right after it, and a ledger written before moves carried times has only the
second one. Where no event in the stop has a time the clock stays empty rather
than showing a guess; the dispatcher stamps every event since. Event lines carry
their own clock for the same reason.

The issue and merge-request links are anchors, not text-styled buttons: they open
a page outside the app, and a link that only underlines on hover reads as text.
The issue number sits in the identity row under the title, beside the kind and the
project, and the merge request beside it; the title line keeps the name alone.
When `recordPath` and `projectDirectory` are both set, `RunDetail` offers the
delivery note beside the report's heading, as a sibling of the `<details>` rather
than inside its `<summary>`: folding the report must not hide the note, and a
control nested in a summary is a control the keyboard cannot reach on its own.
The summary keeps a trailing margin so the two never overlap. It opens the note
through
`useUIStore.getState().openContextFile(projectDirectory, recordPath)`, the same
local file path the app uses for any other file, so it works in web, desktop,
VS Code and mobile. The action is absent when the note was never written or the
project entry is gone. The note is a separate document, not a section inside the
panel, so the section nav does not change.

Sessions sit under the stop they served — the fix, and every review or feedback
round — because that is the question they answer: what did the run do here, and
where can I read it. `timelineOf` walks the rail, asks `sessionGroupsOf` what
each stop opened, and numbers the rounds of a stop that opened more than one
session; a stage this build does not know still gets a row, after the rail, so
no session is lost. Each session row carries a chat icon, its title when
`useSessionTitles` has read one *and* that title says something the stop above
it does not — an automation session is auto-named after its first prompt, which
is the phase, so printing "Implementing" under the "Implementing" stop read as a
second state — plus its clock, the status dot for the session the run is polling
right now, and three actions: open, rename, delete. The hidden title stays
reachable as the icon's tooltip. A ledger without `sessions` still offers the
session in progress through `sessionId`. The blocked block prints the reason,
its guide, and the server's own message (`lastError`) underneath: the guide says
what to do, that line says what failed.

The confirmation before an action names the labels it moves (`+ ai-ready`,
`− ai-blocked`) and the account as `@username`, because the whole identity string
of an account is longer than the dialog and says less than the address that will
appear on the issue.

## Automation sessions

Automation sessions have no list of their own. A session is part of the run that
opened it, so it is read in that run's flow log and nowhere else: the runs page
has two tabs, "Open" and "History", and a finished run in the history keeps
its sessions in the same log. Automation sessions are hidden from the global
session list, so the ledger is the only index that names them. A session row
opens the session read-only in the side panel beside the run, so reading one
does not cost the page: `openRunSession` admits the run's `worktreePath` (or its
`projectDirectory`) before it opens the tab, which is what lets a hidden
session be read by ID. Where there is no side panel the session still takes the
main view, with the same directory passed to `setCurrentSession`.

A session is still findable without knowing its run: the search box matches the
run's title, `#iid`, `!mrIid`, branch and project, and — once the query has two
characters — also the titles of the sessions the listed runs opened. Those
titles are not in the ledger, so `useSessionTitles` reads them on demand and
keeps them; the reads start only while a search is being typed, which keeps
opening the page to one request. A match selects the run, and the session is
then one row of its flow log. The matching row says `Session: <title>` so the
match is visible without opening the run, and if every match is on the other tab
the list offers that switch instead of an empty result.

The sidebar has one entry over the page, "Automation runs". The tab lives in
`useUIStore.automationWorkbenchMemory`, not in the body's local state, and the
entry restores it with the selected run instead of resetting the page: a person
who left the page for a session's chat on a phone lands where they left, and a
desktop reader who closed the side panel still has the run in front of them.

### Renaming a session

The rename dialog is opened from the session row in the flow log. It saves through
`renameUnlistedSession` in `sync/session-actions.ts`, which renames against the
run's `worktreePath` and records `user.work.title` without calling
`upsertSession`. That last part is the point: the sidebar reads
`useGlobalSessionsStore.activeSessions`, so upserting a hidden session would put
it in the user's own list. The title is cached per session by `useSessionTitles`
and updated with `rememberSessionTitle`, so the row shows a rename at once
without re-reading every session on each poll.

### Deleting a session

Each session row has a delete action (`automationSessionRemoval.ts`, after the
confirm dialog; wrapped once by `useRemoveAutomationSession` for both surfaces).
It removes the session on this machine only: the ledger keeps its record, so the
row stays until the ledger's retention drops it and says the session is gone. An
automation session never reached the client's session list, so the deletion
registers the run's `worktreePath` as the session's folder first; otherwise the
request would be answered in whichever folder happens to be open. Every stage of
a run works in one worktree, so it is removed only once no session of that run
still needs it (`worktreeFreedBy`) and no other run points at the same
directory; a worktree that fails to go leaves the deletion intact and reports
the failure.

## The board's row

`sourceBoard/SourceBoardGitlabRun.tsx` picks its run by number within the folder
the item was listed from: an issue by `iid`, a change request by `mrIid`. It
shows only a run that has not finished, and offers canceling, resetting and
taking over — the three things a person does because this item is stuck.
Approving or rejecting a plan stays on the page, where the whole list is in
view.
