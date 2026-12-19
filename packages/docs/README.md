# OpenChamber Docs Source

This package is the source-of-truth for OpenChamber public docs content.

## Layout

- `content/docs/*.mdx` - English docs pages (source of truth)
- `content/docs/<locale>/*.mdx` - translations, mirroring the English filenames
  (e.g. `uk/`, `zh-cn/`, `pt-br/`, `fr/`, `tr/`); see `CONTRIBUTING.md` → Localization
- `sidebar.config.json` - docs navigation structure for Starlight sidebar
- `CONTRIBUTING.md` - authoring guide for adding pages, sections, and translations
- `DEPLOYMENT.md` - release/manual packaging and sync trigger model
- `fork/security-sections.json` - fork-owned additions to the localized Security pages,
  generated into `security.mdx` between `openchamber-fork:security:<slot>` MDX markers
  by `node scripts/docs/sync-fork-sections.mjs` (`--check` in CI/gates)

## Local validation

Run from repo root:

```bash
bun run docs:validate
```

This validates:

- frontmatter (`title`, `description`) exists for every MDX page
- sidebar links resolve to existing MDX routes
- root-relative links in page bodies (`[text](/page/)`, `href="/page/"`) resolve to existing MDX routes

## Fork Security sections

After an upstream merge overwrites or conflicts in a localized `security.mdx`, run
`node scripts/docs/sync-fork-sections.mjs` from the repo root to restore the fork sections.
`node scripts/docs/sync-fork-sections.mjs --check` verifies the markers and content match
the single source.

## Deployment model

This repo owns docs content.

Website rendering/deployment happens in `openchamber-website` (`apps/docs`).

Use `.github/workflows/docs-source.yml` to package docs source on release or manual trigger.
