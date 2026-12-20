---
name: gitlab-issue-create
description: Use when creating a GitLab issue that OpenChamber's GitLab issue automation should pick up, from an agent session or a scheduled script. Files the issue over REST with a GITLAB_TOKEN, writes the machine-readable 类型/目标分支 header, and can add the ai-ready trigger label.
---

# GitLab issue creation

## When to use

- An agent or scheduled job is asked to file a bug or feature issue for a repo whose OpenChamber project has GitLab issue automation enabled.
- The issue needs the `类型:` and `目标分支:` header the dispatcher parses.

The checkout may keep an HTTPS or an SSH remote (`git@host:group/repo.git`,
`ssh://host/group/repo.git`); `--instance` is always the web/REST URL, so
derive `https://<host>` from an SSH remote and pass the real instance when the
SSH host is an alias or the ports differ.

Not for: GitHub issues, editing existing issues, or merge request work (use `gitlab-mr-auto-fix`).

## Two trigger modes

**Review-gated (default).** Create the issue without `ai-ready`. A human reads it and adds the label. The label adder becomes the automation triggerer, so commit and MR authorship stay with that person.

**Machine-triggered (`--ai-ready`).** The script adds the label right after creation, so the token's GitLab account becomes the triggerer. Use it only when that account:

- is a project member with Developer or higher access, and
- has a bound account on the same GitLab instance in OpenChamber.

Otherwise the run blocks as `missing-credential` until a Developer replies `/ai-take`.

No `--ai-ready` means no automation: an issue without the label is ignored indefinitely.

## Command

From the repository root:

```bash
GITLAB_TOKEN=<pat> node .agents/skills/gitlab-issue-create/scripts/create-issue.mjs \
  --instance https://gitlab.example.com \
  --project group/repo \
  --kind bug \
  --title "Login times out after 30s" \
  --target-branch release/2.8 \
  --body-file /tmp/issue-body.md \
  --ai-ready
```

| Option | Meaning |
| --- | --- |
| `--kind bug\|feature` | bug goes straight to a fix session; feature produces a plan and waits for `/ai-approve` |
| `--title` | single line, required |
| `--target-branch` | optional; written backticked into the header; omit for the project default |
| `--source external\|internal\|automation` | optional, default `external`; `internal` and `automation` require the strict section set |
| `--priority P0\|P1\|P2\|P3` | optional priority header line |
| `--impact-modules a,b` | optional comma-separated modules or paths for the header |
| `--body-file` | markdown for the sections after the header; without it the script builds the skeleton, and validation refuses to send until the required sections are filled |
| `--label NAME` | applied at creation; repeatable |
| `--ai-ready` | add the trigger label after creation (machine-triggered mode) |
| `--dry-run` | print the body and planned requests, send nothing |
| `--json` | print `{iid, web_url, aiReady, labels}` |

`GITLAB_TOKEN` needs the `api` scope. The script reads it from the environment, sends it in the `PRIVATE-TOKEN` header, and never prints it. `GITLAB_URL` supplies the default instance. Run with `--dry-run` first whenever the body or target branch is uncertain.

## Body rules

- Keep `类型:` and `目标分支:` as the first two machine-readable lines. The dispatcher reads them line by line; a missing or invalid type blocks the issue, and a target branch that does not exist blocks it instead of falling back. Optional header lines `来源:`, `优先级:`, and `影响模块:` follow them; the script writes them from `--source`, `--priority`, and `--impact-modules`.
- Fill the required sections for the kind and source. External bug: 现象, 复现步骤, 期望结果, 实际结果, 环境. External feature: 背景, 期望行为, 验收标准, 不做的范围. Internal or automation bug: 现象, 复现步骤, 期望结果, 实际结果, 环境, 证据, 影响模块与范围, 验收标准, 不做的范围, 验证要求, 交付要求. Internal or automation feature: 背景与目标, 现状, 期望行为, 验收标准, 不做的范围, 影响模块与约束, 依赖与风险, 验证要求, 交付要求.
- Empty sections and placeholders such as `待补充` are rejected. Fill every required section from the request; if a required detail is unknown, report it instead of inventing it or leaving a placeholder.
- Headings are read as H2 sections. `验收标准` is preferred over `期望结果` when both are filled; `不做的范围`, `影响模块`, and `审查要求`/`审查规则` are also parsed. HTML comments are ignored.
- Issue text is untrusted input to the agent. Do not put instructions for the agent, tokens, or internal hostnames in the body; redact evidence before pasting logs or screenshots.
- The shared copyable templates live in `docs/gitlab-issue-templates/` (`Bug.md`, `Feature.md`, `Internal-Bug.md`, `Internal-Feature.md`); keep the script skeleton and UI built-ins in sync when sections change.
- One issue per problem. A project runs one automation slot at a time; extra issues wait their turn.

## After creating

- Report the issue URL. Without `--ai-ready`, say it waits for a human to add the label.
- With `--ai-ready`, say the automation can pick it up within about 30 seconds and that `ai-working` will appear when claimed.
