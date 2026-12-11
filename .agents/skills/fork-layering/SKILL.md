---
name: fork-layering
description: Use when adding or changing behavior this fork keeps private, when deciding where fork code belongs, or when a file this fork has modified is about to grow. Covers the seam rule, where fork code lives, and what an upstream-owned file may contain.
---

# Fork layering

This checkout is a private fork. Every private customization has to survive an upstream
that releases several hundred commits a week, so the cost of a change is not only whether
it works today but how much of an upstream file it occupies tomorrow.

## The rule

Fork behavior lives in a fork-owned module. An upstream-owned file may call it and nothing more.

An upstream-owned file is any file that exists in `upstream/main`. Everything under a
fork feature directory is fork-owned.

## Where fork code lives

| Area | Location |
|---|---|
| Server lifecycle seams | `packages/web/server/lib/fork/` |
| Code-graph integration | `packages/web/server/lib/codegraph/`, `packages/extensions/codegraph/`, `packages/ui/src/lib/codegraph/`, `packages/ui/src/components/codegraph/` |
| Local issues and automation | `packages/web/server/lib/local/`, `packages/web/server/lib/gitlab-issues/`, `packages/ui/src/components/gitlab-runs/` |
| Databases | `packages/web/server/lib/db/`, `packages/ui/src/lib/db-bindings/` |
| Rate gate | `packages/web/server/lib/rate-gate/`, `packages/ui/src/lib/rate-gate/` |
| OCR | `packages/web/server/lib/ocr/` |
| Settings fields and helpers | `packages/ui/src/lib/settings/forkRegistry.ts`, `packages/ui/src/lib/settings/field.ts` |
| Fork UI strings | `packages/ui/src/lib/i18n/messages/*.i18n.ts`, including `fork-ui.i18n.ts` |
| Intranet tooling | `tools/corpctl/`, `scripts/delivery/` |

A new feature gets a new directory under the matching package. It does not get a branch
inside an upstream component.

## What an upstream-owned file may contain

Three forms, nothing else:

1. An import of one fork module.
2. One call into that module, such as `forkRuntime.startServer({...})` or
   `forkRuntime.registerRoutes(app, path, listProjects)`.
3. One spread of a fork registry, such as `...FORK_SETTINGS` or `...codegraphI18n[locale]`.

Not allowed in an upstream-owned file: fork conditionals, fork helper functions, fork
state, or a fork feature's business logic. When a change seems to need one, the seam is
missing — add the seam instead of the code.

One relocation is deliberate: the settings field helpers (`field`, `configField`, `uiStore`,
`setUi`) live in `packages/ui/src/lib/settings/field.ts` so `forkRegistry.ts` can use them
without a module cycle, and `registry.ts` imports them from there. No other upstream
declaration moves out this way; if a seam needs one, it is a design question for the session.

The seam is recognizable by its identifier (`forkRuntime`, `FORK_SETTINGS`, a `*I18n`
fragment), not by a comment. Product code takes no marker comments; the lint rule
`openchamber/no-comments` rejects them.

## Settings

A fork-only setting is a field in `packages/ui/src/lib/settings/forkRegistry.ts`, one of the
three allowed forms. It reaches the registry through the existing `...FORK_SETTINGS` spread.
Do not append fields to the upstream object.

## i18n

Fork keys go in a `*.i18n.ts` fragment under `packages/ui/src/lib/i18n/messages/`, keyed by
locale, and reach each locale dictionary through the fragment spread. This holds for a
fragment upstream owns too: adding keys to its locale sections is the allowed form, because
the alternative is the large inline block in the locale dictionary.

Never add keys inline to a locale file (`en.ts`, `gl.ts`, …): the locale files are
upstream-owned and the inline block is the merge conflict this rule exists to prevent.
Keys that belong to no single feature fragment go in a fork-owned cross-cutting fragment,
`fork-ui.i18n.ts`, the same way. A setting's labels go in the locale's `*.settings.ts`
fragment; append new ones at the end of the object so an upstream insertion elsewhere in
the same file stays conflict-free.

## Generated files

- `bun.lock`: never resolved by hand. Take upstream's lock, then run `bun install`.
- Version fields: the fork's version wins in every `package.json`.
- `changelog/`: read-only, as the root guide says.

## When in doubt

A change that would put more than a few lines into an upstream file is a design question,
not an implementation detail. Bring it to the session before writing it.

The merge procedure and its conflict table are in `upstream-merge`. What the fork still
changes inside upstream files, what is already seamed, and what is deliberately left is in
`references/upstream-deltas.md`; update it when a seam lands or a disposition is chosen.
`node scripts/fork-deltas.mjs` prints that footprint, and its `--check` mode (also part of
`bun run check:changed`) fails when a change grows an upstream-owned file the inventory
does not name. The check looks only at files the change touches, so the older backlog is
not a reason to skip it.
